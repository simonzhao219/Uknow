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
-- 新函式只由 security definer 函式內部呼叫（以 owner 執行），不 grant 任何角色。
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
