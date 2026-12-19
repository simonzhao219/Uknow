-- ============================================================
-- 告警收斂兩個小缺口（第 10 波 S2；R9 §6.3 nit）
-- ============================================================
-- 1. classify_alert_sqlstate：基準＝20261125000001（之後無重定義）。唯一差異＝多一個 57014
--    （statement_timeout／取消）分支，給中性事實而不是泛用的「系統錯誤」。這是共用分類表：呼叫端
--    （open_failed、log_referral_reward_failure）重不重試各不相同，所以句子不含「自動重試」之類的後續；
--    後續行動寫在各呼叫端文案／README。
-- 2. resolve_order_open_alerts：基準＝20261208000001。唯一差異＝訂單為 expired／failed 時也跑，
--    但只標同單 reconcile_exception warning（#559 只處理 completed）；completed 路徑逐字不變，
--    pending／查無單仍回 0。Edge 對帳段在標 expired、收斂回 FAILED 後補呼叫（index.ts）。
--    不重定義 complete_paid_pending_order／process_successful_payment。
-- ============================================================

create or replace function public.classify_alert_sqlstate(p_sqlstate text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_sqlstate
    when '40P01' then '資料庫互鎖'
    when '40001' then '序列化衝突'
    when '57014' then '逾時或被取消（statement_timeout）'
    else '系統錯誤'
  end;
$$;

revoke execute on function public.classify_alert_sqlstate(text) from anon, authenticated, public;

create or replace function public.resolve_order_open_alerts(p_order_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_trade_no text;
  v_n        int;
  v_status   text;
begin
  select transaction_id, status into v_trade_no, v_status
  from public.payment_orders
  where id = p_order_id and status in ('completed', 'expired', 'failed');
  if not found then
    return 0;
  end if;

  -- 差異（第 10 波 S2）：單轉 expired／failed（非 completed 的終態）只收斂對帳例外 warning——
  -- 它的「後續」已無事可做（單不會再被開通）；開通失敗類 error 在這種單上仍要人看，不動。
  if v_status <> 'completed' then
    update public.system_alerts
    set resolved_at = now()
    where resolved_at is null
      and v_trade_no is not null
      and source = 'reconcile-pending-payments'
      and context->>'kind' = 'reconcile_exception'
      and context->>'tradeNo' = v_trade_no;
    get diagnostics v_n = row_count;
    return v_n;
  end if;

  update public.system_alerts
  set resolved_at = now()
  where resolved_at is null
    and (
      (source = 'complete_paid_pending_orders'
        and context->>'kind' = 'open_failed'
        and context->>'order_id' = p_order_id::text)
      or (v_trade_no is not null
        and source = 'reconcile-pending-payments'
        and context->>'reason' = 'resolve_failed'
        and context->>'tradeNo' = v_trade_no)
      or (v_trade_no is not null
        and source = 'resolveOrderFromPayUni'
        and context->>'merTradeNo' = v_trade_no
        and (context->>'kind' = 'process_failed'
          or (message = '付款處理失敗，需人工介入' and not context ? 'reason')))
      -- 差異（第 9 波 S5；W9-7）：對帳迴圈 catch(e) 的例外告警（Edge 本波起帶 kind）。
      or (v_trade_no is not null
        and source = 'reconcile-pending-payments'
        and context->>'kind' = 'reconcile_exception'
        and context->>'tradeNo' = v_trade_no)
    );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.resolve_order_open_alerts(uuid) from anon, authenticated, public;
grant execute on function public.resolve_order_open_alerts(uuid) to service_role;
