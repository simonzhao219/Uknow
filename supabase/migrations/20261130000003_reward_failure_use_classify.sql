-- ============================================================
-- log_referral_reward_failure 改呼叫 classify_alert_sqlstate（R7 §6.3、第 8 波 S6）
-- 基準＝20261115000001 的 log_referral_reward_failure；
-- 唯一差異＝v_reason 由內聯 case 改成 public.classify_alert_sqlstate(p_sqlstate)
-- （與 20261125000001 的另兩支告警函式共用同一張分類表，不再有兩份會漂移）。
-- 文案、context、授權皆不變；classify_alert_sqlstate 見 20261125000001。
-- ============================================================

create or replace function public.log_referral_reward_failure(
  p_source          text,
  p_referee         uuid,
  p_generation      int,   -- null＝三代整批
  p_beneficiary     uuid,
  p_amount          int,
  p_subscription_id uuid,
  p_claim_id        uuid,
  p_sqlstate        text,
  p_sqlerrm         text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_trade_no text;
  v_code     text;
  v_doc      text;
  v_what     text;
  v_reason   text;
begin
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
  if p_beneficiary is not null then
    begin
      select code into v_code
      from public.referral_codes
      where user_id = p_beneficiary and status = 'active'
      limit 1;
    exception when others then
      v_code := null;
    end;
  end if;

  -- W6-24：LINE 推播只取 message 前 60 字，所以「行動＋單號＋第幾代點數」放最前面。
  v_doc := case
    when p_claim_id is not null then '任務續約' || left(p_claim_id::text, 8)
    else coalesce(v_trade_no, '（查無單號）')
  end;
  v_what := case
    when p_generation is null then '三代整批每代' || coalesce(p_amount::text, '?') || '點'
    else '第' || p_generation || '代' || coalesce(p_amount::text, '?') || '點'
  end;
  v_reason := public.classify_alert_sqlstate(p_sqlstate);

  -- 原始錯誤（sqlerrm）只放 context：LINE 是外部通道，PG 原文可能帶約束名或識別碼。
  perform public.log_system_alert(p_source, 'error',
    '【獎金未發・請開 Claude 補發】' || v_doc || ' ' || v_what || ' 沒有發出'
      || case when p_generation is null
              then '（第 1 代推薦人推薦碼 ' || coalesce(v_code, '（無有效推薦碼）') || '）'
              else '（應發給推薦人，推薦碼 ' || coalesce(v_code, '（無有效推薦碼）') || '）' end
      || '。下一步：開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉核對'
      || case when p_generation is null then '三代' else '' end
      || '並補發。'
      || '原因：' || v_reason || '（' || coalesce(p_sqlstate, '?') || '）',
    jsonb_build_object(
      'referee', p_referee, 'generation', p_generation, 'beneficiary', p_beneficiary,
      'amount', p_amount, 'subscription_id', p_subscription_id, 'claim_id', p_claim_id,
      'trade_no', v_trade_no, 'sqlstate', p_sqlstate, 'sqlerrm', p_sqlerrm));
end;
$$;

revoke execute on function public.log_referral_reward_failure(text, uuid, int, uuid, int, uuid, uuid, text, text)
  from anon, authenticated, public;
