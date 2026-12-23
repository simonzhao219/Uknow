-- ============================================================
-- 付款可觀測性：付款頁事件表與 90 天清理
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
