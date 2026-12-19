// ============================================================
// 第 9 波 S1：SQL 自癒寫 open_failed 後再收斂（R8 P2-1、W8-24；
// migration 20261206000001_self_heal_open_alert_resolve）。
//
// 競態：complete_paid_pending_order 的內層子交易（for update skip locked＋開通）擲錯回滾 →
// 訂單列鎖隨子交易釋放 → 外層 handler 寫 open_failed（未提交）。原本等在同一列的 notify
// 此時開通並提交，它的收斂看不到自癒未提交的告警 → 單已 completed，告警卻永久掛著並推 LINE。
// 修法同 Edge 端 W8-10：handler 寫告警後同一區塊再呼叫 resolve_order_open_alerts。
//
// 造序（不靠 sleep）：subscriptions 觸發器讓開通擲錯；system_alerts 的 before insert 觸發器
// 讓「寫 open_failed」那一刻等一把 advisory lock（測試端先握住）→ 自癒卡在 handler 裡時，
// 另一條連線把訂單改成 completed 並提交（＝notify 在 handler 收斂前已提交）→ 放鎖。
// 殘餘窗口（notify 在 handler 重查之後才提交）不在本檔範圍，見 migration 檔頭。
// ============================================================
import { assert, assertEquals } from 'jsr:@std/assert@1';
import postgres from 'npm:postgres@3';
import { adminClient, createTestUser, deleteTestUsers } from './test-helpers.ts';

const DB_URL = Deno.env.get('SUPABASE_DB_URL') ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
type Sql = postgres.Sql;

let seq = 0;
const tradeNo = (tag: string) => `SH${tag}${String(Date.now()).slice(-10)}${seq++}`;

async function seedPaidPending(sql: Sql, userId: string, t: string) {
  const [o] = await sql`
    insert into public.payment_orders
      (user_id, amount, status, payment_method, transaction_id, payuni_response, created_at)
    values (${userId}, 1200, 'pending', 'payuni', ${t},
      ${sql.json({ Status: 'SUCCESS', MerTradeNo: t, TradeNo: `PU-${t}`, TradeAmt: '1200' })},
      now() - interval '1 hour')
    returning id`;
  return o.id as string;
}

/** 同單 open_failed 告警：是否仍未處理（每列一筆）。 */
async function openFailed(sql: Sql, orderId: string): Promise<boolean[]> {
  const rows = await sql`
    select resolved_at is null as open from public.system_alerts
    where source = 'complete_paid_pending_orders' and context->>'kind' = 'open_failed'
      and context->>'order_id' = ${orderId}
    order by created_at`;
  return rows.map((r) => r.open as boolean);
}

async function orderStatus(sql: Sql, id: string) {
  const [o] = await sql`select status from public.payment_orders where id = ${id}`;
  return o.status as string;
}

/**
 * 以觸發器注入故障；回傳拆除函式。
 *  - 該會員的 subscriptions 寫入擲錯（＝自癒開通失敗）；sleepSec 有值時改成「訂單改 completed 後」睡那麼久（造逾時）
 *  - pauseKey 有值：同單 open_failed 寫入前先等 advisory lock pauseKey
 *  - failResolve：同單告警被標 resolved_at 時擲錯（＝收斂本身失敗）
 */
async function inject(
  sql: Sql,
  tag: string,
  userId: string,
  orderId: string,
  opts: { pauseKey?: number; failResolve?: boolean; sleepSec?: number },
) {
  const open = `s1_open_${tag}`;
  const pause = `s1_pause_${tag}`;
  const res = `s1_resolve_${tag}`;
  if (opts.sleepSec === undefined) {
    await sql.unsafe(`
      create or replace function public.${open}() returns trigger language plpgsql as $f$
      begin
        if new.user_id = '${userId}'::uuid then raise exception 'injected open failure'; end if;
        return new;
      end $f$;
      create trigger ${open} before insert on public.subscriptions
        for each row execute function public.${open}();`);
  } else {
    // 訂單已被改成 completed（訂閱也已寫入）之後才睡：逾時時若子交易沒整段回滾，斷言會紅。
    await sql.unsafe(`
      create or replace function public.${open}() returns trigger language plpgsql as $f$
      begin
        if new.id = '${orderId}'::uuid and new.status = 'completed' then
          perform pg_sleep(${opts.sleepSec});
        end if;
        return new;
      end $f$;
      create trigger ${open} after update on public.payment_orders
        for each row execute function public.${open}();`);
  }
  if (opts.pauseKey !== undefined) {
    await sql.unsafe(`
      create or replace function public.${pause}() returns trigger language plpgsql as $f$
      begin
        if new.context->>'kind' = 'open_failed' and new.context->>'order_id' = '${orderId}' then
          perform pg_advisory_xact_lock(${opts.pauseKey});
        end if;
        return new;
      end $f$;
      create trigger ${pause} before insert on public.system_alerts
        for each row execute function public.${pause}();`);
  }
  if (opts.failResolve) {
    await sql.unsafe(`
      create or replace function public.${res}() returns trigger language plpgsql as $f$
      begin
        if new.context->>'order_id' = '${orderId}' and new.resolved_at is not null then
          raise exception 'injected resolve failure';
        end if;
        return new;
      end $f$;
      create trigger ${res} before update on public.system_alerts
        for each row execute function public.${res}();`);
  }
  return async () => {
    await sql.unsafe(`
      drop trigger if exists ${open} on public.subscriptions;
      drop trigger if exists ${open} on public.payment_orders;
      drop function if exists public.${open}();
      drop trigger if exists ${pause} on public.system_alerts;
      drop function if exists public.${pause}();
      drop trigger if exists ${res} on public.system_alerts;
      drop function if exists public.${res}();`);
  };
}

/** 等到自癒連線（pid）卡在 advisory lock 上（＝停在寫 open_failed 那一刻）；只看該連線，並行時不誤判。 */
async function waitAdvisoryWaiter(sql: Sql, pid: number) {
  for (let i = 0; i < 200; i++) {
    const [r] = await sql`select count(*)::int as n from pg_stat_activity
      where pid = ${pid} and wait_event_type = 'Lock' and wait_event = 'advisory'`;
    if (r.n >= 1) return;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error('等不到自癒卡在 open_failed 寫入');
}

/**
 * 造 R8 P2-1 的交錯：自癒開通失敗、卡在寫 open_failed 時，另一條連線把單改成 completed 並提交，
 * 之後放行。回傳自癒的回傳值。
 */
async function raceNotifyBeforeHandlerResolve(sql: Sql, orderId: string, key: number) {
  const heal = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const notify = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const gate = postgres(DB_URL, { max: 1, onnotice: () => {} });
  let pending: Promise<unknown> | undefined;
  try {
    await gate`select pg_advisory_lock(${key})`;
    const [{ pid }] = await heal`select pg_backend_pid() as pid`;
    // postgres.js 的查詢是 lazy：不 execute() 不會送出。
    const call = heal`select public.complete_paid_pending_order(${orderId}::uuid) as r`.execute();
    pending = call;
    await waitAdvisoryWaiter(sql, pid as number);
    // 子交易已回滾、列鎖已放：notify 開通並提交（此處以直接改狀態代表 notify 的提交結果）。
    await notify`update public.payment_orders set status = 'completed' where id = ${orderId}`;
    await gate`select pg_advisory_unlock(${key})`;
    const [row] = await call;
    return row.r as { outcome: string };
  } finally {
    // 中途擲錯（如逾時）時 call 沒被 await：吞掉它的拒絕，免得 unhandled rejection 蓋掉真正的錯。
    pending?.catch(() => {});
    await gate`select pg_advisory_unlock_all()`.catch(() => {});
    await Promise.all([heal.end(), notify.end(), gate.end()]);
  }
}

async function cleanup(sql: Sql, orderId: string) {
  if (orderId) {
    await sql`delete from public.system_alerts where context->>'order_id' = ${orderId}`;
  }
}

Deno.test('complete_paid_pending_order：寫 open_failed 時單已被 notify 開通 → 告警當場標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  let id = '';
  let teardown = async () => {};
  try {
    const m = (await createTestUser(client, { name: '自癒 競態' })).id;
    ids.push(m);
    id = await seedPaidPending(sql, m, tradeNo('R'));
    teardown = await inject(sql, 'race', m, id, { pauseKey: 920601 });

    const r = await raceNotifyBeforeHandlerResolve(sql, id, 920601);
    assertEquals(r.outcome, 'failed');
    assertEquals(await orderStatus(sql, id), 'completed');
    assertEquals(await openFailed(sql, id), [false], '單已 completed，open_failed 不得掛著');
  } finally {
    await teardown();
    await cleanup(sql, id);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('complete_paid_pending_order：開通失敗且單仍 pending → open_failed 留著', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  let id = '';
  let teardown = async () => {};
  try {
    const m = (await createTestUser(client, { name: '自癒 未開通' })).id;
    ids.push(m);
    id = await seedPaidPending(sql, m, tradeNo('P'));
    teardown = await inject(sql, 'pend', m, id, {});

    const [row] = await sql`select public.complete_paid_pending_order(${id}::uuid) as r`;
    assertEquals(row.r.outcome, 'failed');
    assertEquals(await orderStatus(sql, id), 'pending');
    assertEquals(await openFailed(sql, id), [true], '還沒開通，告警要留著');
  } finally {
    await teardown();
    await cleanup(sql, id);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('complete_paid_pending_order：handler 收斂擲錯 → 仍回 failed、open_failed 照寫', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  let id = '';
  let teardown = async () => {};
  try {
    const m = (await createTestUser(client, { name: '自癒 收斂失敗' })).id;
    ids.push(m);
    id = await seedPaidPending(sql, m, tradeNo('F'));
    teardown = await inject(sql, 'resf', m, id, { pauseKey: 920602, failResolve: true });

    const r = await raceNotifyBeforeHandlerResolve(sql, id, 920602);
    assertEquals(r.outcome, 'failed', '收斂失敗不得讓 handler 擲出');
    const alerts = await openFailed(sql, id);
    assert(alerts.length === 1, '收斂失敗不得連告警一起回滾');
    assertEquals(alerts, [true]);
  } finally {
    await teardown();
    await cleanup(sql, id);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// W9-8（#555 審查 nit 4）：外層 handler 原本只有 when others，不接 query_canceled（57014）。
// statement_timeout 落在開通途中 → 整支 RPC 擲錯、沒有 open_failed，Edge 只記 heal 失敗計數。
// ------------------------------------------------------------

Deno.test('complete_paid_pending_order：開通逾時（57014）→ 回 failed 並寫 open_failed', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  let id = '';
  let teardown = async () => {};
  try {
    const m = (await createTestUser(client, { name: '自癒 逾時' })).id;
    ids.push(m);
    id = await seedPaidPending(sql, m, tradeNo('T'));
    teardown = await inject(sql, 'tmo', m, id, { sleepSec: 3 });

    const r = await sql.begin(async (tx) => {
      await tx`set local statement_timeout = '300ms'`;
      const [row] = await tx`select public.complete_paid_pending_order(${id}::uuid) as r`;
      return row.r as { outcome: string };
    }).catch((e) => ({ outcome: `threw ${(e as { code?: string }).code}` }));
    assertEquals(r.outcome, 'failed', '逾時要被 handler 接住、回 failed，不是整支擲錯');
    assertEquals(await orderStatus(sql, id), 'pending', '開通的子交易必須整段回滾');
    const [{ n }] =
      await sql`select count(*)::int as n from public.subscriptions where user_id = ${m}`;
    assertEquals(n, 0, '逾時前已寫的訂閱也要回滾');
    const [a] = await sql`select context->>'sqlstate' as s, resolved_at is null as open, message
      from public.system_alerts
      where source = 'complete_paid_pending_orders' and context->>'kind' = 'open_failed'
        and context->>'order_id' = ${id}`;
    assertEquals({ s: a.s, open: a.open }, { s: '57014', open: true });
    assert(a.message.includes('原因：逾時或被取消（statement_timeout）（57014）'), a.message);
  } finally {
    await teardown();
    await cleanup(sql, id);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});
