-- ============================================================
-- 後台推薦樹：業主已裁「不補」的事件顯示「已裁不補」，不計入獎金缺漏（第 11 波 S4；W11-18）
-- ============================================================
--
-- 為什麼：裁不補（20261225000001）之後推薦資料修好，閘門放行、獎金列卻不存在，後台會標「缺漏」「需要核對」，
--   看到的人可能照缺漏手動補發，裁決等於失效。
--
-- admin_referral_evaluate_event：基準＝20261207000001（之後無重定義）。唯一差異＝多一種結果 ruled_no_pay，只在
--   「該事件有有效裁決、且這一代沒有獎金列」時回。只認這一個事件的裁決：同會員其他事件的缺漏照報；撤回後恢復原判定。
--   缺漏計數（admin_referral_payment_anomalies）只數 missing，因此自動不計入，不必改。
-- 相容：舊前端不認得 ruled_no_pay。此值只在有裁決之後才會出現，部署完成前不要執行 rule_reward_no_pay。
-- ============================================================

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
  v_ruled    boolean := public.referral_reward_ruled_no_pay(p_sub, p_claim);  -- 第 11 波 S4（W11-18）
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
      -- 第 11 波 S4（W11-18）：業主已裁不補且這一代確實沒發 → 不算缺漏，閘門仍擋著時也不必再回報業主。
      -- 已有獎金列、或閘門放行而本來就沒有收獎人的，照原判定。
      when v_ruled and v_actual.user_id is null and (not v_gate_ok or v_expected is not null)
        then 'ruled_no_pay'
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

revoke execute on function public.admin_referral_evaluate_event(uuid, text, timestamptz, uuid, uuid, uuid[], text[])
  from public, anon, authenticated;
