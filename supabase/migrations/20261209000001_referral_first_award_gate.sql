-- ============================================================
-- 首次發獎閘門（第 9 波 S9；W9-15 P2-2、W9-16；業主 2026-12-06 互動選項 Q1～Q4）
-- ============================================================
--
-- 為什麼：三代獎金在開通當下依「現況」推薦鏈發。開通晚於付款時（notify 遺失 → 對帳／結果頁／自癒開通），
--   付款後才換線的上游照拿；repair 經 3a-bis 補綁預設推薦人 D 時，D 的上游換線也看不到（閘門判在補綁前）。
--   後台查帳（§13.2）與 §8.3 自癒對同一事件判「無法判定」、不補，錢卻已發出。
-- 裁決：Q1 被擋整筆三代不發、error 告警交人工；Q2 任務計數／推薦王照做（只擋錢）。
--
-- 1. log_referral_reward_gated（新）：被擋告警（W6-24 前 60 字；同事件未處理不重寫；該事件已有獎金列不寫）。
-- 2. apply_referral_side_effects：基準＝20261125000001（之後無重定義）。唯一差異＝3b 之後新增 3b-bis 閘門，
--    3c 移入 `if v_gate_reason is null` 分支；declare 多 v_recipients、v_gate_reason、v_trade_no。其餘逐字不動。
-- 3. repair_orphaned_payments：基準＝20261207000001（之後無重定義）。唯一差異＝迴圈後新增缺推薦碼 error 告警段
--    （Q4：W9-13 Q3 維持一起擋，偵測後推 LINE）；declare 多 v_trade_no。候選查詢、鎖後重判、迴圈本體不動。
-- 規則本體 referral_event_gate（20261207000001）不動。新函式只由 security definer 函式內部呼叫；
-- 不授權 anon／authenticated，service_role 依 default privileges（20260717000001）持有 EXECUTE。
-- ============================================================

-- ------------------------------------------------------------
-- 1. log_referral_reward_gated
-- ------------------------------------------------------------
create or replace function public.log_referral_reward_gated(
  p_referee         uuid,
  p_subscription_id uuid,
  p_reason          text,     -- referral_event_gate 的原因，或 gate_error
  p_recipients      uuid[]    -- 判定當下的第 1～3 代（referral_award_chain）
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_trade_no text;
  v_why      text;
begin
  -- 已有任一代獎金列＝這筆當初發過（之後才換線）：不是待判定的事件，不告警。
  if exists (
    select 1 from public.reward_transactions
    where type = 'referral_reward' and referee_user_id = p_referee
      and subscription_id is not distinct from p_subscription_id
      and source_claim_id is null
  ) then
    return;
  end if;
  -- 同一事件未處理的被擋告警已在 → 不重寫（repair、notify 重送都會再進來）。
  if exists (
    select 1 from public.system_alerts
    where source = 'apply_referral_side_effects'
      and resolved_at is null
      and context->>'kind' = 'reward_gated'
      and context->>'referee' = p_referee::text
      and (context->>'subscription_id') is not distinct from p_subscription_id::text
  ) then
    return;
  end if;

  if p_subscription_id is not null then
    begin
      select po.transaction_id into v_trade_no
      from public.subscriptions s
      join public.payment_orders po on po.id = s.source_payment_order_id
      where s.id = p_subscription_id;
    exception when others then
      v_trade_no := null;
    end;
  end if;

  -- 原因句與後台推薦樹同一組文案（src/components/admin/referral-tree/referralAudit.ts）。
  v_why := case p_reason
    when 'changed_after'     then '推薦關係在付款後才寫入或有變動（含晚到開通）'
    when 'referrer_mismatch' then '推薦人資料兩處不一致'
    else '閘門判定出錯'
  end;

  -- W6-24：LINE 推播只取 message 前 60 字——行動＋單號＋後果放最前面；沿用「獎金未發」家族，
  -- 手冊〈補發漏發獎金〉的查詢（message like '【獎金未發%'）照樣撈得到。
  perform public.log_system_alert('apply_referral_side_effects', 'error',
    '【獎金未發・請開 Claude 判定】單號 ' || coalesce(v_trade_no, '（查無單號）') || ' 三代獎金未發：'
      || v_why
      || case when p_reason = 'changed_after' then '，現況推薦關係已不是付款當下的樣子' else '' end
      || '，系統不自動補發。'
      || '下一步：開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉第 2 步判定是否補發'
      || '（後台推薦樹此筆為「無法判定」）。',
    jsonb_build_object(
      'kind', 'reward_gated',
      'referee', p_referee,
      'subscription_id', p_subscription_id,
      'trade_no', v_trade_no,
      'reason', p_reason,
      'recipients', to_jsonb(p_recipients)));
end;
$$;

revoke execute on function public.log_referral_reward_gated(uuid, uuid, text, uuid[])
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. apply_referral_side_effects（基準＝20261125000001）
-- ------------------------------------------------------------
create or replace function public.apply_referral_side_effects(
  p_user_id         uuid,
  p_subscription_id uuid,
  p_paid_at         timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_referrer1      uuid;
  v_code_id        uuid;
  v_ref_code       text;
  v_month_key      text;
  v_applied        text[] := '{}';
  v_referee_name   text;   -- 被推薦人（p_user_id）當下名，快照（保留鎖時取得）
  v_reward_amount  int;    -- 每代獎金，取自 reward_config
  v_king_threshold int;    -- 推薦王月門檻，取自 reward_config
  v_recipients     uuid[]; -- 第 9 波 S9：閘門判定當下的第 1～3 代收獎人（referral_award_chain）
  v_gate_reason    text;   -- 第 9 波 S9：null＝可依現況發；否則為不發的原因
  v_trade_no       text;   -- 第 9 波 S9：被擋告警降級版的單號
begin
  -- 可變常數單一真相：讀 reward_config；讀不到就 fallback 回現值。
  select referral_reward_amount, referral_king_monthly_threshold
    into v_reward_amount, v_king_threshold
  from public.reward_config
  where id = true;
  v_reward_amount  := coalesce(v_reward_amount, 100);
  v_king_threshold := coalesce(v_king_threshold, 8);

  -- 鎖住這位使用者的 profiles 列，序列化「同一人」的周邊業務邏輯全程。
  select referred_by_user_id, name into v_referrer1, v_referee_name
  from public.profiles
  where id = p_user_id
  for update;

  -- 3a. 推薦碼：續約 / 補償都沿用既有 active 碼，只有完全沒有時才產生新碼。
  begin
    select id into v_code_id
    from public.referral_codes
    where user_id = p_user_id and status = 'active'
    limit 1;

    if v_code_id is null then
      v_ref_code := public.generate_referral_code();
      insert into public.referral_codes (user_id, code, status, subscription_id)
      values (p_user_id, v_ref_code, 'active', p_subscription_id)
      returning id into v_code_id;
      v_applied := array_append(v_applied, 'referral_code');
    end if;
  exception when others then
    v_code_id := null;
    perform public.log_system_alert('apply_referral_side_effects', 'warning', sqlerrm,
      jsonb_build_object('user_id', p_user_id, 'subscription_id', p_subscription_id, 'step', 'referral_code'));
    raise warning 'apply_referral_side_effects：建立推薦碼失敗（user_id=%): %', p_user_id, sqlerrm;
  end;

  -- 3a-bis. 預設推薦人（0726 0101）：無推薦人的「首購」自動綁定。
  --   解析內含首購判準（subscriptions.is_renewal）、碼合法性
  --  （validate_referral_code：active + 未停權）、自我推薦護欄與
  --   解析失敗告警；此處只負責回寫。回寫在同一把 for update 鎖內。
  if v_referrer1 is null then
    begin
      v_referrer1 := public.resolve_default_referrer(p_user_id, p_subscription_id);
      if v_referrer1 is not null then
        -- S6（W5-52）：changed_at 記付款時點，#167 自癒閘門才放行這筆付款。
        perform set_config('uknow.referred_by_changed_at', coalesce(p_paid_at, now())::text, true);
        update public.profiles
        set referred_by_user_id    = v_referrer1,
            referred_by_code       = (
              select nullif(lower(trim(default_referrer_code)), '')
              from public.reward_config where id = true
            ),
            referred_by_is_default = true
        where id = p_user_id;
        v_applied := array_append(v_applied, 'default_referrer');
      end if;
    exception when others then
      v_referrer1 := null;  -- 任何例外一律視同無推薦人，不阻斷金流
      begin  -- 呼叫端雙保險：告警路徑任何錯誤都不得讓外層子交易回滾（第 7 波 S4 review P0）
        perform public.log_referral_side_effect_failure('default_referrer', p_user_id, null,
          p_subscription_id, sqlstate, sqlerrm);
      exception when others then
        raise warning 'apply_referral_side_effects：告警寫入失敗（step=default_referrer）: %', sqlerrm;
      end;
      raise warning 'apply_referral_side_effects：預設推薦人套用失敗（user_id=%): %', p_user_id, sqlerrm;
    end;
  end if;

  if v_referrer1 is null then
    return jsonb_build_object(
      'success', true, 'user_id', p_user_id,
      'referral_code_id', v_code_id, 'applied', to_jsonb(v_applied)
    );
  end if;

  -- 3b. 推薦關係邊：新約(fresh)換了推薦人時 rewire 到新推薦人；沒變則 no-op。
  begin
    insert into public.referral_edges (referee_user_id, referrer_user_id, referral_code_id)
    values (p_user_id, v_referrer1, v_code_id)
    on conflict (referee_user_id) do update
      set referrer_user_id = excluded.referrer_user_id,
          referral_code_id = excluded.referral_code_id
      where referral_edges.referrer_user_id is distinct from excluded.referrer_user_id;
  exception when others then
    begin  -- 呼叫端雙保險：告警路徑任何錯誤都不得讓外層子交易回滾（第 7 波 S4 review P0）
      perform public.log_referral_side_effect_failure('referral_edge', p_user_id, v_referrer1,
        p_subscription_id, sqlstate, sqlerrm);
    exception when others then
      raise warning 'apply_referral_side_effects：告警寫入失敗（step=referral_edge）: %', sqlerrm;
    end;
    raise warning 'apply_referral_side_effects：建立推薦邊失敗（user_id=%): %', p_user_id, sqlerrm;
  end;

  -- 3b-bis. 首次發獎閘門（第 9 波 S9；W9-15 P2-2、W9-16；業主 2026-12-06 Q1、Q2）：
  --     與 §8.3 自癒、§13.2 查帳同一規則（referral_event_gate）。放在 3a-bis／3b 之後，補綁的預設推薦人
  --     才進得了收獎人；事件時點＝付款時點，晚到開通時才看得出「付款後才換線」。被擋只跳過 3c（三代），
  --     3d 照做（只動第 1 代的任務計數與推薦王）。閘門自己出錯 → gate_error，視同被擋（fail-closed）。
  begin
    select array_agg(c.recipient_id order by c.generation) into v_recipients
    from public.referral_award_chain(p_user_id) c;
    v_gate_reason := public.referral_event_gate(p_user_id, coalesce(p_paid_at, now()), v_recipients);
  exception when others then
    v_gate_reason := 'gate_error';
    raise warning 'apply_referral_side_effects：首次發獎閘門判定失敗（referee=%): %', p_user_id, sqlerrm;
  end;

  if v_gate_reason is not null then
    v_applied := array_append(v_applied, 'reward_gated');
    begin  -- 告警壞掉不得回滾已完成的周邊寫入
      perform public.log_referral_reward_gated(p_user_id, p_subscription_id, v_gate_reason, v_recipients);
    exception when others then
      -- 這是「錢沒發」的唯一通知：完整版寫不進去就再試一次最精簡的（不查去重；單號查不到就寫查無）。
      begin
        v_trade_no := null;
        begin
          select po.transaction_id into v_trade_no
          from public.subscriptions s
          join public.payment_orders po on po.id = s.source_payment_order_id
          where s.id = p_subscription_id;
        exception when others then
          v_trade_no := null;
        end;
        perform public.log_system_alert('apply_referral_side_effects', 'error',
          '【獎金未發・請開 Claude 判定】單號 ' || coalesce(v_trade_no, '（查無單號）')
            || ' 三代獎金未發（告警詳情寫入失敗）。請依 supabase/README〈補發漏發獎金〉第 2 步判定。',
          jsonb_build_object('kind', 'reward_gated', 'referee', p_user_id,
            'subscription_id', p_subscription_id, 'trade_no', v_trade_no,
            'reason', v_gate_reason, 'degraded', true));
      exception when others then
        raise warning 'apply_referral_side_effects：被擋告警寫入失敗（referee=%): %', p_user_id, sqlerrm;
      end;
    end;
  else
    -- 3c. Block A：三代 100P，每筆付款都發（首購＋續約）。共用函數在
    --     rewire 之後才呼叫，確保換線那筆歸新上線。冪等鍵綁 subscription_id。
    begin
      v_applied := v_applied || public.pay_referral_generations(
        p_user_id, v_reward_amount, p_subscription_id, null, '');
    exception when others then
      -- 第 6 波 S1（W6-10）：整批沒發出＝漏發錢，error（推 LINE）。
      perform public.log_referral_reward_failure('apply_referral_side_effects', p_user_id, null,
        v_referrer1, v_reward_amount, p_subscription_id, null, sqlstate, sqlerrm);
      raise warning 'apply_referral_side_effects：三代發獎失敗（referee=%): %', p_user_id, sqlerrm;
    end;
  end if;

  -- 3d. Block B：task +1（pair-history）＋推薦王對帳（可自癒、可多張）。
  --     月份 key 錨定付款時點（p_paid_at）。
  begin
    v_month_key := to_char(coalesce(p_paid_at, now()) at time zone 'Asia/Taipei', 'YYYY-MM');

    -- pair-history：R 從未被 U 計過才算「新下線」。S6（W5-8）：名單另存在
    -- referral_pair_history（新約清當月桶不會刪到它）；插得進去＝第一次配對。
    insert into public.referral_pair_history (referrer_user_id, referee_user_id, first_month_key)
    values (v_referrer1, p_user_id, v_month_key)
    on conflict (referrer_user_id, referee_user_id) do nothing;
    if found then
      insert into public.task_progress (user_id, total_referrals, monthly_referrals)
      values (
        v_referrer1, 1,
        jsonb_build_object(v_month_key, jsonb_build_array(p_user_id::text))
      )
      on conflict (user_id) do update set
        total_referrals   = task_progress.total_referrals + 1,
        monthly_referrals = jsonb_set(
          task_progress.monthly_referrals,
          array[v_month_key],
          coalesce(task_progress.monthly_referrals -> v_month_key, '[]'::jsonb)
            || to_jsonb(p_user_id::text)
        ),
        updated_at = now();
      v_applied := array_append(v_applied, 'task');
    end if;

    -- 推薦王：獨立於上面的 if 做當月冪等對帳——即使某次 append 成功而
    -- 這裡失敗，下一次任何付款都會把漏發的 credit 補上（自癒）。
    perform public.reconcile_king_credits(v_referrer1, v_month_key, v_king_threshold);
  exception when others then
    begin  -- 呼叫端雙保險：告警路徑任何錯誤都不得讓外層子交易回滾（第 7 波 S4 review P0）
      perform public.log_referral_side_effect_failure('task_king', p_user_id, v_referrer1,
        p_subscription_id, sqlstate, sqlerrm);
    exception when others then
      raise warning 'apply_referral_side_effects：告警寫入失敗（step=task_king）: %', sqlerrm;
    end;
    raise warning 'apply_referral_side_effects：任務/推薦王處理失敗（referee=%): %', p_user_id, sqlerrm;
  end;

  return jsonb_build_object(
    'success',          true,
    'user_id',          p_user_id,
    'referral_code_id', v_code_id,
    'applied',          to_jsonb(v_applied)
  );
end;
$$;

revoke execute on function public.apply_referral_side_effects(uuid, uuid, timestamptz)
  from anon, authenticated, public;

-- ------------------------------------------------------------
-- 3. repair_orphaned_payments（基準＝20261207000001）
-- ------------------------------------------------------------
create or replace function public.repair_orphaned_payments(p_user_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_candidate       record;
  v_repaired_ids    uuid[] := '{}';
  v_failed          jsonb  := '[]'::jsonb;
  v_candidate_count int    := 0;
  v_trade_no        text;   -- 第 9 波 S9：缺推薦碼告警的單號
begin
  -- 第 7 波 S4（W7-9 Q1＝A）：全量路徑（null）一個交易跨多位會員，子交易列鎖留到整批結束，
  -- 與線上付款互鎖（同 20261115000001 檔頭的環）。生產只由 Edge 逐人呼叫，關掉全量。
  if p_user_id is null then
    raise exception using errcode = 'U6R02',
      message = 'repair_orphaned_payments：必須逐人呼叫（帶 p_user_id），全量路徑已關閉';
  end if;
  for v_candidate in
    select distinct po.user_id, s.id as subscription_id, po.completed_at as paid_at
    from public.payment_orders po
    join public.subscriptions s on s.source_payment_order_id = po.id
    join public.profiles pr on pr.id = po.user_id
    where po.status = 'completed'
      and (p_user_id is null or po.user_id = p_user_id)
      -- #167 閘門（第 9 波 S4，W9-13）：與後台查帳同一規則（referral_event_gate）。付款人、
      -- 第 1、2 代任一人的推薦人在付款後才變動或實際寫入、第 1、2 代推薦人與推薦邊不一致
      -- → 整筆不補、交人工；付款人本人 changed_at＝付款時點（這筆付款寫的換線）照補。
      and public.referral_heal_gate_ok(po.user_id, po.completed_at)
      and (
        -- (a) 已付款完成卻沒有 active 推薦碼——每個付款成功的人都該有一個
        not exists (
          select 1 from public.referral_codes rc
          where rc.user_id = po.user_id and rc.status = 'active'
        )
        or (
          -- 有記錄推薦來源，但推薦鏈上該領獎勵的某一代還沒領到
          -- （用這一次付款事件的 subscription_id 當冪等鍵，跟
          -- apply_referral_side_effects 的判斷條件一致）
          pr.referred_by_user_id is not null
          and (
            not exists (
              select 1 from public.reward_transactions rt
              where rt.referee_user_id = po.user_id and rt.generation = 1 and rt.subscription_id = s.id
            )
            or exists (
              select 1
              from public.referral_edges e1
              join public.referral_edges e2 on e2.referee_user_id = e1.referrer_user_id
              where e1.referee_user_id = po.user_id
                and not exists (
                  select 1 from public.reward_transactions rt
                  where rt.referee_user_id = po.user_id and rt.generation = 2 and rt.subscription_id = s.id
                )
            )
            or exists (
              select 1
              from public.referral_edges e1
              join public.referral_edges e2 on e2.referee_user_id = e1.referrer_user_id
              join public.referral_edges e3 on e3.referee_user_id = e2.referrer_user_id
              where e1.referee_user_id = po.user_id
                and not exists (
                  select 1 from public.reward_transactions rt
                  where rt.referee_user_id = po.user_id and rt.generation = 3 and rt.subscription_id = s.id
                )
            )
          )
        )
      )
    -- W9-15：處理順序確定（付款時點、訂閱 id），前一筆的補綁才會一致地影響後一筆的重判。
    order by po.completed_at, s.id
  loop
    -- W9-15：取付款人鎖後重判閘門。同一次呼叫內前一筆經 3a-bis 補綁推薦人後，候選查詢的判定已過時；
    -- 重判只會多擋（W9-14 Q9：後續單照擋，與後台一致），並收窄上游換線的 TOCTOU 窗口。
    perform 1 from public.profiles where id = v_candidate.user_id for update;
    if not public.referral_heal_gate_ok(v_candidate.user_id, v_candidate.paid_at) then
      continue;
    end if;
    v_candidate_count := v_candidate_count + 1;
    begin
      perform public.apply_referral_side_effects(
        v_candidate.user_id, v_candidate.subscription_id, v_candidate.paid_at);
      v_repaired_ids := array_append(v_repaired_ids, v_candidate.user_id);
    exception when others then
      v_failed := v_failed || jsonb_build_object('user_id', v_candidate.user_id, 'error', sqlerrm);
      perform public.log_system_alert('repair_orphaned_payments', 'error', sqlerrm,
        jsonb_build_object('user_id', v_candidate.user_id, 'subscription_id', v_candidate.subscription_id));
      raise warning 'repair_orphaned_payments：修復 user_id=% 失敗: %', v_candidate.user_id, sqlerrm;
    end;
  end loop;

  -- 第 9 波 S9（Q4）：跑完（不論有無候選）仍「有已完成付款卻沒有 active 推薦碼」＝補建被閘門整筆擋下
  -- （W9-13 Q3 維持一起擋）或 3a 自己失敗。原本只有付款當下那則不推 LINE 的 warning；這裡推 error。
  -- 整段包例外：告警壞掉不影響已完成的補發。
  begin
    -- 沒有候選時迴圈不取鎖；同一人兩個並行 repair（雙分頁）都會過去重而各推一則——先取付款人鎖序列化
    -- （同一人其他路徑皆以這把鎖序列化，不引入新鎖序）。
    perform 1 from public.profiles where id = p_user_id for update;
    if exists (select 1 from public.payment_orders po
               where po.user_id = p_user_id and po.status = 'completed')
       and not exists (select 1 from public.referral_codes rc
                       where rc.user_id = p_user_id and rc.status = 'active')
       -- 去重：同會員寫過（不論是否已標處理）且其後沒有新的已完成付款就不再寫——業主裁「不補」標處理後，
       -- 會員每次載入個人頁都會跑 repair，不能每次重推 LINE。
       and not exists (select 1 from public.system_alerts sa
                       where sa.source = 'repair_orphaned_payments'
                         and sa.context->>'kind' = 'referral_code_missing'
                         and sa.context->>'referee' = p_user_id::text
                         -- 以開通時點（訂閱建立）比：completed_at 是付款時點、晚到開通時會早於舊告警。
                         and sa.created_at >= (select max(s.created_at) from public.subscriptions s
                                               where s.user_id = p_user_id)) then
      select po.transaction_id into v_trade_no
      from public.payment_orders po
      where po.user_id = p_user_id and po.status = 'completed'
      order by po.completed_at desc nulls last, po.id
      limit 1;
      perform public.log_system_alert('repair_orphaned_payments', 'error',
        '【推薦碼未建立・請開 Claude 補建】單號 ' || coalesce(v_trade_no, '（查無單號）')
          || ' 會員已付款但沒有推薦碼，自動補建未完成（多半是付款後推薦關係有變動、自癒整筆擋下，也可能是建碼本身失敗）。'
          || '下一步：開一個 Claude Code session，請它依 supabase/README〈補建推薦碼〉處理。',
        jsonb_build_object('kind', 'referral_code_missing', 'referee', p_user_id, 'trade_no', v_trade_no));
    end if;
  exception when others then
    raise warning 'repair_orphaned_payments：缺推薦碼告警寫入失敗（user_id=%）: %', p_user_id, sqlerrm;
  end;

  return jsonb_build_object(
    'candidates_found',  v_candidate_count,
    'repaired_count',    coalesce(array_length(v_repaired_ids, 1), 0),
    'repaired_user_ids', to_jsonb(v_repaired_ids),
    'failed',            v_failed
  );
end;
$$;

revoke execute on function public.repair_orphaned_payments(uuid) from anon, authenticated, public;
