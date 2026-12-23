-- ============================================================
-- 付款可觀測性：1. 付款頁事件表與 90 天清理  2. 重複建單告警的自動標處理
-- （見 checkout-events.ts、checkout-events.test.ts；README〈會員說付款頁打不開〉）
--
-- 背景（2026-12-23）：有會員 7 分鐘內建單 5 次都沒付成，我們的紀錄在「建單成功」之後就斷了，
-- 查不出卡在「送往統一金流」還是「統一金流頁面上」。結帳頁改在三個時點各記一筆：
--   submit  送出表單前
--   leave   結帳頁被卸載（pagehide）
--   back    回到結帳頁（bfcache 還原，或重新載入時仍有未完成的嘗試）
-- 每單每步一列（重送不重複），時間一律用伺服器時間。只供診斷，不參與付款、對帳或開通。
-- 不記 IP、姓名、Email、電話。
-- ============================================================

create table public.payment_checkout_events (
  id         bigint generated always as identity primary key,
  order_id   uuid not null references public.payment_orders (id) on delete cascade,
  step       text not null check (step in ('submit', 'leave', 'back')),
  user_agent text check (char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  unique (order_id, step)
);

comment on table public.payment_checkout_events is
  '付款頁事件（submit／leave／back），每單最多 3 列；Edge 以 service_role 寫入，90 天後清除。只供診斷。';

create index payment_checkout_events_created_idx on public.payment_checkout_events (created_at);

alter table public.payment_checkout_events enable row level security;
-- RLS 無 policy 已擋住 API 角色；再 revoke 一次，RLS 不是唯一防線。
revoke all on table public.payment_checkout_events from anon, authenticated, public;
grant all on table public.payment_checkout_events to service_role;

create or replace function public.prune_payment_checkout_events(p_older_than_days int default 90)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  delete from public.payment_checkout_events
   where created_at < now() - make_interval(days => p_older_than_days);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke execute on function public.prune_payment_checkout_events(int) from anon, authenticated, public;
grant execute on function public.prune_payment_checkout_events(int) to service_role;

-- 以 job 名稱 upsert。第 53 分：與既有排程（7、17、23、41 分）錯開。
select cron.schedule(
  'prune-payment-checkout-events',
  '53 4 * * *',
  $$select public.prune_payment_checkout_events()$$
);

-- ============================================================
-- 2. resolve_order_open_alerts：基準＝20261210000001（之後無重定義）。唯一差異＝completed 路徑多標
--    該會員的 checkout_repeated_no_result（告警由 checkout-events.ts 寫）；expired／failed 路徑不變。
--    Edge（notify／對帳）與 DB 自癒都已呼叫它，不必改呼叫端。
-- ============================================================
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
  v_user_id  uuid;
begin
  select transaction_id, status, user_id into v_trade_no, v_status, v_user_id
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
      -- 差異（第 11 波 S2）：該會員付款完成，「多次建單沒結果」就解決了。以會員比對，不是以單號——
      -- 告警記的是寫入當下那張單，實際付成的可能是另一張。這張單開通之後才寫的告警不算：舊單的通知
      -- 會重送，不得關掉後來的事。開通時點看訂閱建立時間；completed_at 是付款時點（可能只有日期）。
      or (source = 'checkout_repeated_no_result'
        and context->>'user_id' = v_user_id::text
        and not exists (
          select 1 from public.subscriptions s
          where s.source_payment_order_id = p_order_id
            and s.created_at < system_alerts.created_at))
    );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.resolve_order_open_alerts(uuid) from anon, authenticated, public;
grant execute on function public.resolve_order_open_alerts(uuid) to service_role;
