-- ============================================================
-- 自癒閘門與後台查帳閘門同一規則（第 9 波 S4；W8-16、W9-10、W9-12、W9-13）
-- ============================================================
--
-- 為什麼：§8.3 自癒（repair_orphaned_payments／repair_orphaned_claim_rewards）只看付款人本人的
--   referred_by_changed_at。第 1、2 代在事件之後才換線（或晚到開通才實際寫入）時，自癒照現況把獎金
--   補給事件當下不在鏈上的人；後台查帳（§13.2）同一情形判「無法判定」。業主裁兩者共用同一規則（W9-13）。
--
-- 1. referral_event_gate（新）：規則本體，原樣搬自 admin_referral_evaluate_event 第 1～2 段。
-- 2. referral_heal_gate_ok（新）：自癒用薄包裝，以 referral_award_chain 取收獎人。
-- 3. admin_referral_evaluate_event：基準＝20261201000001（之後無重定義）。唯一差異＝內聯的
--    v_gate_ok／v_reason 計算改呼叫 1。簽章、回傳、ACL 不變（create or replace 保留 ACL）。
-- 4. profiles.referred_by_written_at 的 column comment 更新（自癒也看）。
-- 5. repair_orphaned_payments、6. repair_orphaned_claim_rewards：候選查詢閘門改呼叫 2（見各段）。
-- 新函式只由 security definer 函式內部呼叫（以 owner 執行）；不授權 anon／authenticated，
-- service_role 依 default privileges（20260717000001）持有 EXECUTE。
-- ============================================================

-- ------------------------------------------------------------
-- 1～2. 規則與自癒包裝
-- ------------------------------------------------------------
create or replace function public.referral_event_gate(
  p_user       uuid,
  p_at         timestamptz,
  p_recipients uuid[]
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_reason text;
begin
  -- 條件與判定順序原樣搬自 admin_referral_evaluate_event（20261201000001）：
  -- 1) p_at 為 null 或付款人／第 1、2 代任一人的推薦人在事件後才變動或實際寫入 → changed_after；
  --    付款人本人 changed_at＝事件時點（這筆付款自己寫的換線）不算（W8-12）。
  -- 2) 第 1、2 代的會員資料推薦人與推薦邊不一致（含缺邊）→ referrer_mismatch，覆寫 1)；
  --    p_at 為 null 也不早退。
  -- p_recipients 為 referral_award_chain 的收獎人；成環的那代為 null，被 array_remove 剔除。
  if not (p_at is not null and not exists (
    select 1 from public.profiles pr
    where pr.id = any(array_remove(array[p_user, p_recipients[1], p_recipients[2]], null))
      and (pr.referred_by_changed_at > p_at
        or (pr.id = p_user and pr.referred_by_written_at > p_at
            and pr.referred_by_changed_at is distinct from p_at)
        or (pr.id <> p_user and pr.referred_by_written_at > p_at)))) then
    v_reason := 'changed_after';
  end if;
  if exists (
    select 1 from public.profiles pr
    left join public.referral_edges e on e.referee_user_id = pr.id
    where pr.id = any(array_remove(array[p_recipients[1], p_recipients[2]], null))
      and pr.referred_by_user_id is distinct from e.referrer_user_id) then
    v_reason := 'referrer_mismatch';
  end if;
  return v_reason;
end;
$$;

revoke execute on function public.referral_event_gate(uuid, timestamptz, uuid[])
  from public, anon, authenticated;

comment on function public.referral_event_gate(uuid, timestamptz, uuid[]) is
  '事件（付款／推薦王領取）能否依現況推薦鏈判定：null＝可；changed_after／referrer_mismatch＝不可。'
  '後台查帳（admin_referral_evaluate_event）與 §8.3 自癒（referral_heal_gate_ok）共用，規則只在此一處。';

create or replace function public.referral_heal_gate_ok(p_user uuid, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- 收獎人取法同 admin_referral_payment_events（20261116000004）；本函式不含規則。
  select public.referral_event_gate(
    p_user, p_at,
    (select array_agg(c.recipient_id order by c.generation)
     from public.referral_award_chain(p_user) c)) is null;
$$;

revoke execute on function public.referral_heal_gate_ok(uuid, timestamptz)
  from public, anon, authenticated;

comment on function public.referral_heal_gate_ok(uuid, timestamptz) is
  '§8.3 自癒閘門：以 referral_award_chain 取第 1、2 代後呼叫 referral_event_gate；true＝可依現況補發。';

-- ------------------------------------------------------------
-- 3. admin_referral_evaluate_event（基準＝20261201000001）
-- ------------------------------------------------------------
create or replace function public.admin_referral_evaluate_event(
  p_user       uuid,
  p_kind       text,
  p_at         timestamptz,
  p_sub        uuid,
  p_claim      uuid,
  p_recipients uuid[],
  p_reasons    text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_gate_ok  boolean;
  v_reason   text;
  v_out      jsonb := '[]'::jsonb;
  v_actual   record;
  v_result   text;
  v_expected uuid;
begin
  if p_kind = 'payment' and p_sub is null then
    v_gate_ok := false;
    v_reason := 'no_subscription';
  else
    -- 第 9 波 S4（W9-13）：可判定條件收斂到 referral_event_gate，與 §8.3 自癒共用。
    v_reason := public.referral_event_gate(p_user, p_at, p_recipients);
    v_gate_ok := v_reason is null;
  end if;

  for g in 1..3 loop
    v_expected := p_recipients[g];
    select rt.user_id, rt.amount, pr.name as name into v_actual
    from public.reward_transactions rt
    left join public.profiles pr on pr.id = rt.user_id
    where rt.type = 'referral_reward'
      and rt.referee_user_id = p_user
      and rt.generation = g
      and ((p_kind = 'payment' and p_sub is not null and rt.subscription_id = p_sub)
        or (p_kind = 'claim' and rt.source_claim_id = p_claim))
    order by rt.created_at, rt.id
    limit 1;

    v_result := case
      when not v_gate_ok then 'undeterminable'
      when p_reasons[g] = 'cycle' then 'cycle_stopped'
      when p_reasons[g] = 'no_referrer' then 'not_applicable'
      when v_actual.user_id is null then 'missing'
      when v_actual.user_id <> v_expected then 'recipient_mismatch'
      else 'paid'
    end;

    v_out := v_out || jsonb_build_object(
      'generation', g,
      'result', v_result,
      'reason', case when v_result = 'undeterminable' then v_reason end,
      'expected_id', v_expected,
      'expected_name', (select name from public.profiles where id = v_expected),
      'actual_id', v_actual.user_id,
      'actual_name', v_actual.name,
      'actual_amount', v_actual.amount);
  end loop;
  return v_out;
end;
$$;


-- ------------------------------------------------------------
-- 4. column comment
-- ------------------------------------------------------------
comment on column public.profiles.referred_by_written_at is
  '推薦人欄最近一次實質變動「實際寫入」的交易開始時點（觸發器以 now() 維護，不讀 uknow.referred_by_changed_at）。'
  '與 referred_by_changed_at 的差＝晚到開通延遲；後台查帳與 §8.3 自癒閘門共用（referral_event_gate）。'
  'null＝本欄上線前的 legacy 列（回填後仍為 null 者），閘門視為不晚於。';

-- ------------------------------------------------------------
-- 5. repair_orphaned_payments（基準＝20261125000001，之後無重定義）
--    差異：(1) 候選查詢頂層的 #167 閘門改呼叫 referral_heal_gate_ok（整筆三代都不補，W9-13）；
--    (2) W9-15：候選依付款時點、訂閱 id 排序，迴圈內取付款人鎖後重判閘門（同一次呼叫內補綁後的後續單照擋）。
--    缺推薦碼分支 (a) 一併被擋（W9-13 接受；手冊〈補建推薦碼〉）。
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
-- 6. repair_orphaned_claim_rewards（基準＝20261125000001，之後無重定義）
--    差異：(1) 候選查詢的 #167 閘門改呼叫 referral_heal_gate_ok（事件時點＝claimed_at）；
--    (2) W9-15：候選多取 claimed_at，鎖後重判閘門。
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
