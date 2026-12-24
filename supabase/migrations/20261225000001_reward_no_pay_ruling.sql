-- ============================================================
-- 業主裁「不補」的獎金，系統要記住（第 11 波 S4；W10-15）
-- ============================================================
--
-- 為什麼：被首次發獎閘門擋下的付款／任務續約，業主可以裁「不補」。原本只把告警標處理，兩支自癒只看現況——推薦資料之後
--   恢復一致（例如推薦人自己續約付款，apply_referral_side_effects 會把他的推薦連結寫回來），會員下次載入個人頁就把三代發出去
--   （R10 P2-1 實測）。客服已回「不符合發放條件」，點數卻入帳，而且沒有新告警。
--
-- 裁決存哪：獨立的表 referral_reward_rulings，以「事件」（訂閱或任務續約）為鍵，不放告警 context——
--   * 告警去重只看未處理的，同一事件可以有多則（gate_error 與 referrer_mismatch）；
--   * 「發獎逾時」又被擋時，reward_gated 告警已隨逾時回滾，沒有告警可寫；
--   * 告警日後清理不影響裁決。
--   「標記已處理」（resolved_at）不等於裁「不補」；本檔之前已核銷的告警一律視為沒有裁決，不回填。
--   只對 profiles 設外鍵（刪會員連帶刪除），刻意不對 subscriptions／referral_king_rewards 設：claim_referral_king_reward 先鎖訂閱
--   再碰會員資料，裁決先鎖會員資料，插入時再等訂閱的外鍵鎖會反序互鎖。改由 rule_reward_no_pay 檢查事件確實屬於該會員。
--
-- 並發：rule_reward_no_pay 先鎖付款人的 profiles 列，與自癒、付款開通同一把。裁決先提交 → 自癒取鎖後看得到、不發；
--   自癒先提交 → 裁決看到獎金已入帳而拒絕。首次發獎未提交前告警也看不見，無從裁決。等鎖上限 3 秒，逾時整筆不寫。
-- 57014：不新增也不更動任何例外處理的範圍，W11-5／W10-12 的行為不變。
--
-- 重定義的函式（基準＝目前最後一版）與最小差異：
-- 1. pay_referral_generations：基準 20261115000001。唯一差異＝開頭有裁決就 return array['no_pay_ruling']。三代獎金唯一的系統
--    寫入口，三個呼叫端都經過這裡；不擲錯、不寫告警，所以不會被記成「發獎失敗」；沒有推薦人仍回空陣列，分得開。
-- 2. log_referral_reward_gated：基準 20261212000001。唯一差異＝已裁不補就 return（同「已有獎金列」）。
-- 3. repair_orphaned_payments：基準 20261209000001。唯一差異＝候選條件：缺獎金那段加「沒有裁決」；另加一段「已裁決、且推薦連結與
--    會員資料推薦人不符或缺任務配對」。不能整筆排除（推薦碼、連結、任務、推薦王仍要補），也不能照舊當缺獎金（每次載入個人頁都
--    重跑一次）。沒有裁決的付款，候選條件與原本等價。
-- 4. repair_orphaned_claim_rewards：基準 20261207000001。差異＝候選與取鎖後各加一次裁決檢查。
-- apply_referral_side_effects、claim_referral_king_reward、process_successful_payment 不重定義。
--
-- 更正 20261210000001 檔頭與註解：「expired 單不會再被開通」不正確——expired 的單之後收到付款成功仍會轉 completed
--   （R10 nit 1）。行為無害（只標掉對帳例外 warning），已套用的 migration 不改，更正記在這裡。
-- ============================================================

-- ------------------------------------------------------------
-- 0. 裁決表與查詢
-- ------------------------------------------------------------
create table public.referral_reward_rulings (
  id              uuid primary key default gen_random_uuid(),
  referee_user_id uuid not null references public.profiles(id) on delete cascade,  -- 付款人／領取者
  subscription_id uuid,            -- 付款事件（與 reward_transactions 的冪等鍵相同）
  claim_id        uuid,            -- 任務續約事件（referral_king_rewards.id）
  ruling          text not null default 'no_pay' check (ruling = 'no_pay'),
  identifier      text not null,   -- 裁決時核對過的單號（查無單號為 subscription_id）或 claim_id
  note            text not null,   -- 裁決原因
  alert_id        uuid,            -- 依哪一則告警裁的（告警可能日後清理，不設外鍵）
  created_at      timestamptz not null default now(),
  revoked_at      timestamptz,
  revoke_note     text,
  constraint referral_reward_rulings_one_event check (num_nonnulls(subscription_id, claim_id) = 1),
  constraint referral_reward_rulings_revoke_pair check ((revoked_at is null) = (revoke_note is null))
);

comment on table public.referral_reward_rulings is
  '業主裁「不補」的三代獎金事件（W10-15）；只由 rule_reward_no_pay／revoke_reward_no_pay 寫入，撤回留紀錄不刪列';

-- 同一事件最多一筆有效裁決；同時是發獎與自癒查詢用的索引。
create unique index referral_reward_rulings_active_sub_uniq
  on public.referral_reward_rulings (subscription_id) where revoked_at is null and subscription_id is not null;
create unique index referral_reward_rulings_active_claim_uniq
  on public.referral_reward_rulings (claim_id) where revoked_at is null and claim_id is not null;
create index idx_referral_reward_rulings_referee on public.referral_reward_rulings (referee_user_id);

alter table public.referral_reward_rulings enable row level security;
revoke all on public.referral_reward_rulings from public, anon, authenticated;

create or replace function public.referral_reward_ruled_no_pay(p_subscription_id uuid, p_claim_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.referral_reward_rulings
                 where subscription_id = p_subscription_id and revoked_at is null)
      or exists (select 1 from public.referral_reward_rulings
                 where claim_id = p_claim_id and revoked_at is null);
$$;

revoke execute on function public.referral_reward_ruled_no_pay(uuid, uuid) from public, anon, authenticated;
grant execute on function public.referral_reward_ruled_no_pay(uuid, uuid) to service_role;

-- ------------------------------------------------------------
-- 1. pay_referral_generations（基準＝20261115000001）
-- ------------------------------------------------------------
create or replace function public.pay_referral_generations(
  p_referee         uuid,
  p_amount          int,
  p_subscription_id uuid  default null,
  p_claim_id        uuid  default null,
  p_description_tag text  default ''
)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref1         uuid;
  v_ref2         uuid;
  v_ref3         uuid;
  v_referee_name text;
  v_ref1_name    text;
  v_applied      text[] := '{}';
begin
  -- 第 11 波 S4（W10-15）：業主裁「不補」的事件不發，回傳標記讓呼叫端與「沒有推薦人」（空陣列）分得開。
  if public.referral_reward_ruled_no_pay(p_subscription_id, p_claim_id) then
    return array['no_pay_ruling'];
  end if;

  -- gen1 收獎者 = 被推薦人（p_referee）的直接上線；名字快照供獎勵明細顯示。
  select referred_by_user_id, name into v_ref1, v_referee_name
  from public.profiles where id = p_referee;
  if v_ref1 is null then
    return v_applied;
  end if;
  -- S6：收獎者＝付款人本人＝資料已成環（不應發生），本代與其後各代都不發。
  if v_ref1 = p_referee then
    perform public.log_system_alert('referral_cycle_detected', 'error',
      '推薦關係成環：付款人出現在自己的推薦鏈上，本代與其後各代不發獎',
      jsonb_build_object('referee', p_referee, 'generation', 1,
        'subscription_id', p_subscription_id, 'claim_id', p_claim_id));
    return v_applied;
  end if;
  select name into v_ref1_name from public.profiles where id = v_ref1;

  -- gen1（被推薦人的推薦人即收獎者本人，故 referee_referrer_name 留 NULL）
  if not exists (
    select 1 from public.reward_transactions
    where referee_user_id = p_referee and generation = 1
      and subscription_id is not distinct from p_subscription_id
      and source_claim_id  is not distinct from p_claim_id
  ) then
    begin
      insert into public.reward_transactions
        (user_id, type, amount, generation, referee_user_id, subscription_id, source_claim_id,
         description, referee_name, referee_referrer_name)
      values
        (v_ref1, 'referral_reward', p_amount, 1, p_referee, p_subscription_id, p_claim_id,
         '推薦獎勵（第 1 代' || p_description_tag || '）', v_referee_name, null);
      v_applied := array_append(v_applied, 'gen1');
    exception when unique_violation then
      -- 冪等撞唯一索引＝這一代已發過（並行路徑先寫成），不告警。
      null;
    when others then
      perform public.log_referral_reward_failure('pay_referral_generations', p_referee, 1, v_ref1,
        p_amount, p_subscription_id, p_claim_id, sqlstate, sqlerrm);
    end;
  end if;

  -- gen2（被推薦人的直接上線 = v_ref1，帶入括號名字快照）
  select referrer_user_id into v_ref2
  from public.referral_edges where referee_user_id = v_ref1;

  if v_ref2 = p_referee then
    perform public.log_system_alert('referral_cycle_detected', 'error',
      '推薦關係成環：付款人出現在自己的推薦鏈上，本代與其後各代不發獎',
      jsonb_build_object('referee', p_referee, 'generation', 2,
        'subscription_id', p_subscription_id, 'claim_id', p_claim_id));
    return v_applied;
  end if;

  if v_ref2 is not null then
    if not exists (
      select 1 from public.reward_transactions
      where referee_user_id = p_referee and generation = 2
        and subscription_id is not distinct from p_subscription_id
        and source_claim_id  is not distinct from p_claim_id
    ) then
      begin
        insert into public.reward_transactions
          (user_id, type, amount, generation, referee_user_id, subscription_id, source_claim_id,
           description, referee_name, referee_referrer_name)
        values
          (v_ref2, 'referral_reward', p_amount, 2, p_referee, p_subscription_id, p_claim_id,
           '推薦獎勵（第 2 代' || p_description_tag || '）', v_referee_name, v_ref1_name);
        v_applied := array_append(v_applied, 'gen2');
      exception when unique_violation then
        -- 冪等撞唯一索引＝這一代已發過（並行路徑先寫成），不告警。
        null;
      when others then
        perform public.log_referral_reward_failure('pay_referral_generations', p_referee, 2, v_ref2,
        p_amount, p_subscription_id, p_claim_id, sqlstate, sqlerrm);
      end;
    end if;

    -- gen3
    select referrer_user_id into v_ref3
    from public.referral_edges where referee_user_id = v_ref2;

    if v_ref3 = p_referee then
      perform public.log_system_alert('referral_cycle_detected', 'error',
        '推薦關係成環：付款人出現在自己的推薦鏈上，本代與其後各代不發獎',
        jsonb_build_object('referee', p_referee, 'generation', 3,
          'subscription_id', p_subscription_id, 'claim_id', p_claim_id));
      return v_applied;
    end if;

    if v_ref3 is not null then
      if not exists (
        select 1 from public.reward_transactions
        where referee_user_id = p_referee and generation = 3
          and subscription_id is not distinct from p_subscription_id
          and source_claim_id  is not distinct from p_claim_id
      ) then
        begin
          insert into public.reward_transactions
            (user_id, type, amount, generation, referee_user_id, subscription_id, source_claim_id,
             description, referee_name, referee_referrer_name)
          values
            (v_ref3, 'referral_reward', p_amount, 3, p_referee, p_subscription_id, p_claim_id,
             '推薦獎勵（第 3 代' || p_description_tag || '）', v_referee_name, v_ref1_name);
          v_applied := array_append(v_applied, 'gen3');
        exception when unique_violation then
          -- 冪等撞唯一索引＝這一代已發過（並行路徑先寫成），不告警。
          null;
        when others then
          perform public.log_referral_reward_failure('pay_referral_generations', p_referee, 3, v_ref3,
        p_amount, p_subscription_id, p_claim_id, sqlstate, sqlerrm);
        end;
      end if;
    end if;
  end if;

  return v_applied;
end;
$$;

revoke execute on function public.pay_referral_generations(uuid, int, uuid, uuid, text)
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. log_referral_reward_gated（基準＝20261212000001）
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
  -- 第 11 波 S4（W10-15）：業主已裁「不補」＝判定過了，不再告警。
  if public.referral_reward_ruled_no_pay(p_subscription_id, p_claim_id) then
    return;
  end if;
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
-- 3. repair_orphaned_payments（基準＝20261209000001）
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
          -- 第 11 波 S4（W10-15）：業主裁「不補」的付款，缺獎金不算缺漏。
          and not public.referral_reward_ruled_no_pay(s.id, null)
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
        or (
          -- 第 11 波 S4：已裁「不補」只擋三代；推薦連結或任務配對還缺就照補（補齊後不再是候選）。
          pr.referred_by_user_id is not null
          and public.referral_reward_ruled_no_pay(s.id, null)
          and (
            not exists (
              select 1 from public.referral_edges e
              where e.referee_user_id = po.user_id and e.referrer_user_id = pr.referred_by_user_id
            )
            or not exists (
              select 1 from public.referral_pair_history h
              where h.referee_user_id = po.user_id and h.referrer_user_id = pr.referred_by_user_id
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
    -- double-checked（W9-24，#564 獨立審查 P2-1）：先不取鎖判一次（絕大多數呼叫到此為止、不鎖），成立才取付款人鎖
    -- 再判一次——同一人兩個並行 repair（雙分頁）因此不會各推一則；同一人其他路徑皆以這把鎖序列化，不引入新鎖序。
    if exists (select 1 from public.payment_orders po
               where po.user_id = p_user_id and po.status = 'completed')
       and not exists (select 1 from public.referral_codes rc
                       where rc.user_id = p_user_id and rc.status = 'active') then
      perform 1 from public.profiles where id = p_user_id for update;
    end if;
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
                         -- 沒有任何訂閱（舊資料／人工刪過）時 max 為 null，coalesce 成 -infinity，去重照樣成立（P2-2）。
                         and sa.created_at >= coalesce((select max(s.created_at) from public.subscriptions s
                                                        where s.user_id = p_user_id), '-infinity'::timestamptz)) then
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

-- ------------------------------------------------------------
-- 4. repair_orphaned_claim_rewards（基準＝20261207000001）
-- ------------------------------------------------------------
create or replace function public.repair_orphaned_claim_rewards(p_user_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reward_amount   int;
  v_candidate       record;
  v_candidate_count int := 0;
  v_repaired_count  int := 0;
begin
  -- 第 7 波 S4（W7-9 Q1＝A）：全量路徑（null）一個交易跨多位會員，子交易列鎖留到整批結束，
  -- 與線上付款互鎖（同 20261115000001 檔頭的環）。生產只由 Edge 逐人呼叫，關掉全量。
  if p_user_id is null then
    raise exception using errcode = 'U6R02',
      message = 'repair_orphaned_claim_rewards：必須逐人呼叫（帶 p_user_id），全量路徑已關閉';
  end if;
  select referral_reward_amount into v_reward_amount from public.reward_config where id = true;
  v_reward_amount := coalesce(v_reward_amount, 100);

  for v_candidate in
    select rkr.id as claim_id, rkr.user_id as claimer_id, rkr.claimed_at
    from public.referral_king_rewards rkr
    join public.profiles pr on pr.id = rkr.user_id
    where rkr.status = 'claimed'
      and (p_user_id is null or rkr.user_id = p_user_id)
      and pr.referred_by_user_id is not null
      -- #167 閘門（第 9 波 S4，W9-13）：同 repair_orphaned_payments，事件時間 = claimed_at。
      -- 付款人本人豁免為與後台等價而保留，claim 路徑不寫推薦人，實務不觸發。
      and public.referral_heal_gate_ok(rkr.user_id, rkr.claimed_at)
      -- 第 11 波 S4（W10-15）：這支只補獎金，業主裁「不補」的直接排除。
      and not public.referral_reward_ruled_no_pay(null, rkr.id)
      and not exists (
        select 1 from public.reward_transactions rt
        where rt.referee_user_id = rkr.user_id
          and rt.generation = 1
          and rt.source_claim_id = rkr.id
      )
    -- 排序：全量路徑已關（第 7 波 S4），只剩逐人呼叫；排序僅保留處理順序穩定。
    order by rkr.user_id, rkr.id
  loop
    -- 並行防線（ref P1-2）：與同一人另一個 repair 序列化——先鎖 claimer 的
    -- profiles 列，拿到鎖後重查；對方已補完（commit 後新 snapshot 看得到）就跳過。
    perform 1 from public.profiles where id = v_candidate.claimer_id for update;
    if exists (
      select 1 from public.reward_transactions rt
      where rt.referee_user_id = v_candidate.claimer_id
        and rt.generation = 1
        and rt.source_claim_id = v_candidate.claim_id
    ) then
      continue;
    end if;
    -- W9-15：取鎖後重判閘門（同 repair_orphaned_payments；只會多擋）。
    if not public.referral_heal_gate_ok(v_candidate.claimer_id, v_candidate.claimed_at) then
      continue;
    end if;
    -- 第 11 波 S4：等鎖期間可能剛裁「不補」。
    if public.referral_reward_ruled_no_pay(null, v_candidate.claim_id) then
      continue;
    end if;
    v_candidate_count := v_candidate_count + 1;
    begin
      perform public.pay_referral_generations(
        v_candidate.claimer_id, v_reward_amount, null, v_candidate.claim_id, '・任務續約');
      v_repaired_count := v_repaired_count + 1;
    exception when others then
      perform public.log_system_alert('repair_orphaned_claim_rewards', 'error', sqlerrm,
        jsonb_build_object('claim_id', v_candidate.claim_id, 'claimer_id', v_candidate.claimer_id));
      raise warning 'repair_orphaned_claim_rewards：補發失敗（claim_id=%）: %', v_candidate.claim_id, sqlerrm;
    end;
  end loop;

  return jsonb_build_object(
    'candidates_found', v_candidate_count,
    'repaired_count',   v_repaired_count
  );
end;
$$;

revoke execute on function public.repair_orphaned_claim_rewards(uuid) from anon, authenticated, public;

-- ------------------------------------------------------------
-- 5. reward_ruling_preview：由告警解出事件（唯讀）。手冊裁決前先看，rule_reward_no_pay 也用同一份。
--    查無告警或告警不屬於可裁的兩種 → 0 列。
-- ------------------------------------------------------------
create or replace function public.reward_ruling_preview(p_alert_id uuid)
returns table (
  alert_kind       text,         -- reward_gated（首次發獎被擋）／payout_timeout（發獎逾時）
  gated_reason     text,         -- 告警當時記的被擋原因
  gate_now         text,         -- 閘門現況：null＝放行；gate_error＝判定出錯
  referee_user_id  uuid,
  referee_name     text,
  identifier       text,         -- 裁決時要照抄的識別字
  event_at         timestamptz,  -- 付款／領取時點
  paid_amount      int,          -- 付款金額；任務續約為 null
  subscription_id  uuid,
  claim_id         uuid,
  recipients       jsonb,        -- 依現況推薦鏈的第 1～3 代
  existing_rewards jsonb,        -- 該事件已發的三代獎金
  active_ruling_id uuid          -- 已有的「不補」裁決
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ctx jsonb;
begin
  select case when a.context->>'kind' = 'reward_gated' then 'reward_gated' else 'payout_timeout' end,
         a.context
    into alert_kind, v_ctx
  from public.system_alerts a
  where a.id = p_alert_id
    and ((a.source in ('apply_referral_side_effects', 'claim_referral_king_reward')
          and a.context->>'kind' = 'reward_gated')
      or (a.source = 'process_successful_payment' and a.severity = 'error'
          and a.context->>'sqlstate' = '57014'));
  if not found then
    return;
  end if;

  gated_reason    := v_ctx->>'reason';
  referee_user_id := coalesce(v_ctx->>'referee', v_ctx->>'user_id')::uuid;
  subscription_id := (v_ctx->>'subscription_id')::uuid;
  claim_id        := (v_ctx->>'claim_id')::uuid;
  select p.name into referee_name from public.profiles p where p.id = referee_user_id;

  -- 識別字與時點一律從原始資料取，不信告警內的副本；事件不屬於這位會員時 event_at 為 null。
  if claim_id is not null then
    select k.id::text, k.claimed_at into identifier, event_at
    from public.referral_king_rewards k
    where k.id = claim_id and k.user_id = referee_user_id and k.status = 'claimed';
  else
    select coalesce(po.transaction_id, s.id::text), po.completed_at, po.amount
      into identifier, event_at, paid_amount
    from public.subscriptions s
    left join public.payment_orders po on po.id = s.source_payment_order_id
    where s.id = subscription_id and s.user_id = referee_user_id;
  end if;

  begin
    select jsonb_agg(jsonb_build_object('generation', c.generation, 'user_id', c.recipient_id,
             'name', (select p.name from public.profiles p where p.id = c.recipient_id),
             'stop_reason', c.stop_reason) order by c.generation),
           public.referral_event_gate(referee_user_id, event_at,
             array_agg(c.recipient_id order by c.generation))
      into recipients, gate_now
    from public.referral_award_chain(referee_user_id) c;
  exception when others then
    gate_now := 'gate_error';  -- 只供顯示與 rule_reward_no_pay 拒收，不當成「不放行」
  end;

  select coalesce(jsonb_agg(jsonb_build_object('generation', rt.generation, 'user_id', rt.user_id,
           'amount', rt.amount, 'created_at', rt.created_at) order by rt.generation), '[]'::jsonb)
    into existing_rewards
  from public.reward_transactions rt
  where rt.type = 'referral_reward' and rt.referee_user_id = reward_ruling_preview.referee_user_id
    and (rt.subscription_id = reward_ruling_preview.subscription_id
      or rt.source_claim_id = reward_ruling_preview.claim_id);

  select r.id into active_ruling_id
  from public.referral_reward_rulings r
  where r.revoked_at is null
    and (r.subscription_id = reward_ruling_preview.subscription_id
      or r.claim_id = reward_ruling_preview.claim_id);
  return next;
end;
$$;

revoke execute on function public.reward_ruling_preview(uuid) from public, anon, authenticated;
grant execute on function public.reward_ruling_preview(uuid) to service_role;

-- ------------------------------------------------------------
-- 6. rule_reward_no_pay：記下「不補」。任一項對不上就擲 U11R1、什麼都不寫。
-- ------------------------------------------------------------
create or replace function public.rule_reward_no_pay(p_alert_id uuid, p_identifier text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
set lock_timeout = '3s'
as $$
declare
  v_ev       record;
  v_id       uuid;
  v_already  boolean := false;
  v_resolved int;
begin
  if coalesce(trim(p_note), '') = '' then
    raise exception using errcode = 'U11R1', message = '裁決原因必填，沒有寫入任何資料';
  end if;

  select * into v_ev from public.reward_ruling_preview(p_alert_id);
  if v_ev.alert_kind is null then
    raise exception using errcode = 'U11R1',
      message = '查無告警，或這則不是「首次發獎被擋」／「發獎逾時」告警（發放失敗屬於應發，不能裁不補），沒有寫入任何資料';
  end if;
  if v_ev.event_at is null or v_ev.identifier is distinct from trim(p_identifier) then
    raise exception using errcode = 'U11R1',
      message = '單號（任務續約為完整 claim_id）與這則告警的事件不符，沒有寫入任何資料；請先跑 reward_ruling_preview 核對';
  end if;

  -- 與自癒、付款開通同一把鎖；取到後重讀，才看得到對方剛提交的獎金或裁決。
  perform 1 from public.profiles where id = v_ev.referee_user_id for update;
  select * into v_ev from public.reward_ruling_preview(p_alert_id);

  if v_ev.active_ruling_id is not null then
    v_id := v_ev.active_ruling_id;
    v_already := true;
  else
    if v_ev.existing_rewards <> '[]'::jsonb then
      raise exception using errcode = 'U11R1',
        message = '這筆已有獎金入帳，不能裁不補，沒有寫入任何資料；請停下回報業主';
    end if;
    -- 發獎逾時本身不是「被擋」：只有閘門目前明確不放行才收，判定出錯也拒收。
    if v_ev.alert_kind = 'payout_timeout'
       and (v_ev.gate_now is null or v_ev.gate_now = 'gate_error') then
      raise exception using errcode = 'U11R1',
        message = '這筆發獎逾時目前沒有被閘門擋下（或閘門判定出錯），不能裁不補，沒有寫入任何資料；請照「發獎逾時」處理';
    end if;
    insert into public.referral_reward_rulings
      (referee_user_id, subscription_id, claim_id, identifier, note, alert_id)
    values (v_ev.referee_user_id, v_ev.subscription_id, v_ev.claim_id, v_ev.identifier, trim(p_note), p_alert_id)
    returning id into v_id;
  end if;

  -- 同事件的被擋告警一併標處理。發獎逾時告警不動：它還涵蓋任務、推薦碼與推薦連結，要人核對完才核銷。
  update public.system_alerts
  set resolved_at = now()
  where resolved_at is null
    and source in ('apply_referral_side_effects', 'claim_referral_king_reward')
    and context->>'kind' = 'reward_gated'
    and context->>'referee' = v_ev.referee_user_id::text
    and (context->>'subscription_id' = v_ev.subscription_id::text
      or context->>'claim_id' = v_ev.claim_id::text);
  get diagnostics v_resolved = row_count;

  return jsonb_build_object(
    'ruling_id', v_id, 'already_ruled', v_already,
    'referee_name', v_ev.referee_name, 'identifier', v_ev.identifier, 'event_at', v_ev.event_at,
    'alerts_resolved', v_resolved);
exception when lock_not_available then
  raise exception using errcode = '55P03',
    message = '這位會員的資料正被其他作業使用（付款開通或自癒），沒有寫入任何資料，請稍後重跑';
end;
$$;

revoke execute on function public.rule_reward_no_pay(uuid, text, text) from public, anon, authenticated;
grant execute on function public.rule_reward_no_pay(uuid, text, text) to service_role;

-- ------------------------------------------------------------
-- 7. revoke_reward_no_pay：撤回（留紀錄）。之後自癒依現況重判，放行才補。
-- ------------------------------------------------------------
create or replace function public.revoke_reward_no_pay(p_ruling_id uuid, p_identifier text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
set lock_timeout = '3s'
as $$
declare
  v_r    public.referral_reward_rulings;
  v_at   timestamptz;
  v_gate text;
begin
  if coalesce(trim(p_note), '') = '' then
    raise exception using errcode = 'U11R1', message = '撤回原因必填，沒有寫入任何資料';
  end if;
  select * into v_r from public.referral_reward_rulings where id = p_ruling_id;
  if v_r.id is null or v_r.identifier is distinct from trim(p_identifier) then
    raise exception using errcode = 'U11R1', message = '查無裁決，或單號與裁決不符，沒有寫入任何資料';
  end if;

  perform 1 from public.profiles where id = v_r.referee_user_id for update;
  update public.referral_reward_rulings
  set revoked_at = now(), revoke_note = trim(p_note)
  where id = p_ruling_id and revoked_at is null;
  if not found then
    raise exception using errcode = 'U11R1', message = '這筆裁決先前已撤回，沒有寫入任何資料';
  end if;

  if v_r.claim_id is not null then
    select claimed_at into v_at from public.referral_king_rewards where id = v_r.claim_id;
  else
    select po.completed_at into v_at
    from public.subscriptions s join public.payment_orders po on po.id = s.source_payment_order_id
    where s.id = v_r.subscription_id;
  end if;
  begin
    select public.referral_event_gate(v_r.referee_user_id, v_at, array_agg(c.recipient_id order by c.generation))
      into v_gate
    from public.referral_award_chain(v_r.referee_user_id) c;
  exception when others then
    v_gate := 'gate_error';
  end;

  -- gate_now 為 null＝自癒下次會補；否則仍被擋，要補得走手冊第 3 步。
  return jsonb_build_object('ruling_id', v_r.id, 'identifier', v_r.identifier, 'gate_now', v_gate);
exception when lock_not_available then
  raise exception using errcode = '55P03',
    message = '這位會員的資料正被其他作業使用（付款開通或自癒），沒有寫入任何資料，請稍後重跑';
end;
$$;

revoke execute on function public.revoke_reward_no_pay(uuid, text, text) from public, anon, authenticated;
grant execute on function public.revoke_reward_no_pay(uuid, text, text) to service_role;
