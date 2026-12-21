-- ============================================================
-- 付款路徑「獎金未發・請開 Claude 判定」告警收尾（第 10 波 S3；W10-6(a)、W10-9、W10-10）
-- ============================================================
--
-- 為什麼：付款開通被首次發獎閘門擋下時，【獎金未發・請開 Claude 判定】是「錢沒發」的唯一通知。
--   (a) 完整版經 log_system_alert（20260716000004）寫入，它吞掉 INSERT 例外，apply_referral_side_effects 3b-bis 的
--       精簡版退路（degraded=true）接不到「完整版寫不進去」——錢沒發卻可能沒有任何告警（#571 Copilot、W10-6(a)）。
--       精簡版自己也經 log_system_alert，寫不進去時最內層的 raise warning 同樣到不了。
--   (b) 付款口徑仍寫「系統不自動補發」，與實際行為不符：推薦資料修好或暫時性 gate_error 消失後，repair_orphaned_payments
--       依現況重判會補發（W10-6(b)、#573 複核 P2-3）。業主 Q4（W10-7）維持自動補發、告警人工核銷（W10-10：不自動標掉）。
--   (c) gate_error 時後台推薦樹依現況重判，不一定是「無法判定」（可能顯示「缺漏」）（#573 複核 nit）。
-- 任務續約那條路已由 20261211000001（#573）改為直接 insert、Q4 口徑；本檔把付款路徑收成同一作法。
--
-- 1. log_referral_reward_gated：基準＝20261211000001（之後無重定義）。簽章不變（5 參數）。差異三處——
--    付款分支 perform log_system_alert → 直接 insert system_alerts（source／severity／context 不變）；
--    付款結尾「，系統不自動補發。」→「，目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷。」（與任務續約逐字同）；
--    括號句改由 v_audit 依原因分流（gate_error 寫「可能顯示『缺漏』，以本告警為準」，其餘維持「無法判定」），兩個分支共用。
--    去重、已有獎金列判斷、識別字、原因句、context 鍵逐字不動。
-- 2. apply_referral_side_effects：基準＝20261209000001（之後無重定義）。唯一差異＝3b-bis 精簡版退路
--    perform log_system_alert → 直接 insert system_alerts（欄位值逐字不變）。完整版擲錯 → 外層 exception 接住 → 精簡版；
--    精簡版也擲錯 → 最內層 exception → raise warning。兩層都在子交易內，不回滾推薦碼／推薦邊／任務計數。
-- 同類掃描：全部 migration 中有「完整版失敗 → 精簡版」退路設計的只有這兩處（付款、任務續約）；其他經 log_system_alert 的
--   告警沒有退路（吞錯是它們的設計：告警不得讓付款路徑失敗）。
-- 權限：兩支函式簽章不變，revoke 照舊重下（冪等）。
-- ============================================================

-- ------------------------------------------------------------
-- 1. log_referral_reward_gated（基準＝20261211000001）
-- ------------------------------------------------------------
create or replace function public.log_referral_reward_gated(
  p_referee         uuid,
  p_subscription_id uuid,
  p_reason          text,     -- referral_event_gate 的原因，或 gate_error
  p_recipients      uuid[],   -- 判定當下的第 1～3 代（referral_award_chain）
  p_claim_id        uuid default null   -- 任務續約（推薦王 credit）；null＝付款
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source   text := case when p_claim_id is null then 'apply_referral_side_effects'
                          else 'claim_referral_king_reward' end;
  v_trade_no text;
  v_why      text;
  v_head     text;
  v_audit    text;   -- 第 10 波 S3：括號內的後台推薦樹標籤，依原因分流
begin
  -- 已有任一代獎金列＝這筆當初發過（之後才換線）：不是待判定的事件，不告警。
  -- 任務續約只有首次領取會走到這裡（已領早退），實務上不成立，保留為對稱。
  if exists (
    select 1 from public.reward_transactions
    where type = 'referral_reward' and referee_user_id = p_referee
      and ((p_claim_id is null and subscription_id is not distinct from p_subscription_id
            and source_claim_id is null)
        or (p_claim_id is not null and source_claim_id = p_claim_id))
  ) then
    return;
  end if;
  -- 同一事件未處理的被擋告警已在 → 不重寫。任務續約的 source 與 log_referral_reward_failure 共用，
  -- 去重必帶 kind，否則會被同 source 的發獎失敗告警吞掉。
  if exists (
    select 1 from public.system_alerts
    where source = v_source
      and resolved_at is null
      and context->>'kind' = 'reward_gated'
      and context->>'referee' = p_referee::text
      and ((p_claim_id is null
            and (context->>'subscription_id') is not distinct from p_subscription_id::text)
        or (p_claim_id is not null and context->>'claim_id' = p_claim_id::text))
  ) then
    return;
  end if;

  if p_claim_id is null then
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
    v_head := '單號 ' || coalesce(v_trade_no, '（查無單號）');
    v_why := case p_reason
      when 'changed_after'     then '推薦關係在付款後才寫入或有變動（含晚到開通）'
      when 'referrer_mismatch' then '推薦人資料兩處不一致'
      else '閘門判定出錯'
    end || case when p_reason = 'changed_after' then '，現況推薦關係已不是付款當下的樣子' else '' end;
  else
    -- 任務續約：識別字沿用 log_referral_reward_failure 的「任務續約 <claim_id 前 8 碼>」；事件時點＝本次領取。
    v_head := '任務續約 ' || left(p_claim_id::text, 8);
    v_why := case p_reason
      when 'changed_after'     then '領取時推薦關係正在變動'
      when 'referrer_mismatch' then '領取時推薦人資料不一致'
      else '閘門判定出錯'
    end;
  end if;

  -- 第 10 波 S3（#573 複核 nit）：gate_error 時後台依現況重判，不一定是「無法判定」（可能顯示「缺漏」）。
  v_audit := case when p_reason = 'gate_error'
    then '（閘門出錯時後台推薦樹依現況重判，可能顯示「缺漏」，以本告警為準）。'
    else '（後台推薦樹此筆為「無法判定」）。'
  end;

  -- W6-24：LINE 推播只取 message 前 60 字——行動＋識別字＋後果放最前面；沿用「獎金未發」家族，
  -- 手冊〈補發漏發獎金〉的查詢（message like '【獎金未發%'）照樣撈得到。
  if p_claim_id is null then
    -- 第 10 波 S3（W10-6(a)、W10-10）：付款也直接 insert（log_system_alert 吞 INSERT 錯誤，apply_referral_side_effects
    -- 的精簡版退路會失效）；結尾與任務續約同口徑（業主 Q4），不再寫「系統不自動補發」。
    insert into public.system_alerts (source, severity, message, context)
    values (v_source, 'error',
      '【獎金未發・請開 Claude 判定】' || v_head || ' 三代獎金未發：'
        || v_why
        || '，目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷。'
        || '下一步：開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉第 2 步判定是否補發'
        || v_audit,
      jsonb_build_object(
        'kind', 'reward_gated',
        'referee', p_referee,
        'subscription_id', p_subscription_id,
        'trade_no', v_trade_no,
        'reason', p_reason,
        'recipients', to_jsonb(p_recipients)));
  else
    -- 任務續約直接 insert（不經 log_system_alert：它吞 INSERT 錯誤，呼叫端的精簡版退路會失效；#573 審查）。
    -- 措辭依業主 Q4：資料修好或暫時性 gate_error 消失後，自癒可能自動補發，告警仍須人工核銷。
    insert into public.system_alerts (source, severity, message, context)
    values (v_source, 'error',
      '【獎金未發・請開 Claude 判定】' || v_head || ' 三代獎金未發：'
        || v_why
        || '，目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷。'
        || '下一步：開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉第 2 步判定是否補發'
        || v_audit,
      jsonb_build_object(
        'kind', 'reward_gated',
        'referee', p_referee,
        'claim_id', p_claim_id,
        'reason', p_reason,
        'recipients', to_jsonb(p_recipients)));
  end if;
end;
$$;

revoke execute on function public.log_referral_reward_gated(uuid, uuid, text, uuid[], uuid)
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. apply_referral_side_effects（基準＝20261209000001）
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
        -- 第 10 波 S3（W10-6(a)）：直接 insert，寫不進去才會落到下面的 warning（log_system_alert 會吞錯）。
        insert into public.system_alerts (source, severity, message, context)
        values ('apply_referral_side_effects', 'error',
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
