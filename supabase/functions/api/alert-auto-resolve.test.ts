// ============================================================
// 第 8 波 S2：同單已 completed 就自動標掉三種開通失敗告警（R7 P2-1＋W7-18；
// migration 20261130000004_alert_auto_resolve）。
//
// 三種告警（同一張單的「付了錢、沒開通」在三個出口各寫一則）：
//   * resolveOrderFromPayUni「付款處理失敗，需人工介入」（notify／對帳查詢路徑的 RPC 擲錯；
//     context.kind=process_failed，舊列沒有 kind、以 message 認）
//   * reconcile-pending-payments `resolve_failed`（對帳查詢路徑收斂失敗）
//   * complete_paid_pending_orders `open_failed`（heal 單筆開通擲錯）
// 三條收斂路徑（heal／notify／查詢）共用 resolve_order_open_alerts(order_id)：
// 訂單必須已 completed 才標；只標同單；冪等。
// ============================================================
import { assert, assertEquals } from 'jsr:@std/assert@1';
import postgres from 'npm:postgres@3';
import { encryptPayUni, generatePayUniHash } from './crypto.ts';
import {
  adminClient,
  createTestUser,
  deleteTestUsers,
  ensureEdgeFunctionEnv,
} from './test-helpers.ts';

// 與 payuni-notify*.test.ts／reconcile-converge.test.ts 同一組值：各檔都在模組載入時寫環境變數。
const KEY = '0123456789abcdef0123456789abcdef';
const IV = '0123456789ab';
const PRICE = 1200;

ensureEdgeFunctionEnv();
Deno.env.set('PAYUNI_MER_ID', 'TESTMER');
Deno.env.set('PAYUNI_HASH_KEY', KEY);
Deno.env.set('PAYUNI_HASH_IV', IV);
Deno.env.set('PAYUNI_SANDBOX', 'false');
Deno.env.set('FRONTEND_URL', 'https://frontend.test');
Deno.env.set('RECONCILE_SECRET', 'reconcile-converge-test-secret');

const { app, reconcilePendingOrders, resolveSystemAlerts } = await import('./index.ts');
const { CONTROL_ALERT_SOURCE, runPositiveControl, positiveControlDbDeps } = await import(
  './payuni-positive-control.ts'
);

const DB_URL = Deno.env.get('SUPABASE_DB_URL') ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
type Sql = postgres.Sql;

const PROCESS_FAILED_MSG = '付款處理失敗，需人工介入';
const RESOLVE_SIG = 'public.resolve_order_open_alerts(uuid)';

let seq = 0;
const tradeNo = (tag: string) => `AR${tag}${String(Date.now()).slice(-10)}${seq++}`;

async function seedPending(sql: Sql, userId: string, t: string, paid: boolean) {
  const [o] = await sql`
    insert into public.payment_orders
      (user_id, amount, status, payment_method, transaction_id, payuni_response, created_at)
    values (${userId}, ${PRICE}, 'pending', 'payuni', ${t},
      ${
    paid
      ? sql.json({ Status: 'SUCCESS', MerTradeNo: t, TradeNo: `PU-${t}`, TradeAmt: '1200' })
      : null
  },
      now() - interval '1 hour')
    returning id`;
  return o.id as string;
}

/** 三種開通失敗告警各一則（舊格式的付款處理失敗：沒有 kind）。 */
async function seedOpenAlerts(sql: Sql, orderId: string, t: string) {
  await sql`select public.log_system_alert('resolveOrderFromPayUni', 'error', ${PROCESS_FAILED_MSG},
    ${sql.json({ merTradeNo: t, error: 'deadlock detected' })})`;
  await sql`select public.log_system_alert('reconcile-pending-payments', 'error', 'x',
    ${sql.json({ reason: 'resolve_failed', tradeNo: t, message: 'deadlock detected' })})`;
  await sql`select public.log_system_alert('complete_paid_pending_orders', 'error', 'x',
    ${sql.json({ kind: 'open_failed', order_id: orderId, trade_no: t })})`;
}

type Row = { source: string; reason: string | null; open: boolean };

/** 同單的所有告警（以單號或 order id 認），標出是否仍未處理。 */
async function alertsOf(sql: Sql, orderId: string, t: string): Promise<Row[]> {
  // postgres.js 回 Result（Array 子類別）：攤成一般陣列，assertEquals 才比得到內容。
  return [
    ...await sql`
    select source, coalesce(context->>'kind', context->>'reason') as reason,
      resolved_at is null as open
    from public.system_alerts
    where context->>'order_id' = ${orderId} or context->>'merTradeNo' = ${t}
      or context->>'tradeNo' = ${t}
    order by source, created_at`,
  ] as unknown as Row[];
}

async function cleanup(sql: Sql, orderId: string, t: string) {
  await sql`delete from public.system_alerts
    where context->>'order_id' = ${orderId} or context->>'merTradeNo' = ${t}
      or context->>'tradeNo' = ${t}`;
}

// 以觸發器讓該會員的 subscriptions 寫入擲錯（＝開通失敗）；回傳拆除函式。
async function failOpen(sql: Sql, userId: string, tag: string) {
  const fn = `s2_fail_${tag}`;
  await sql.unsafe(`
    create or replace function public.${fn}() returns trigger language plpgsql as $f$
    begin
      if new.user_id = '${userId}'::uuid then raise exception 'injected open failure'; end if;
      return new;
    end $f$;
    create trigger ${fn} before insert on public.subscriptions
      for each row execute function public.${fn}();`);
  return async () => {
    await sql.unsafe(`drop trigger if exists ${fn} on public.subscriptions;
      drop function if exists public.${fn}();`);
  };
}

async function orderStatus(sql: Sql, id: string) {
  const [o] = await sql`select status from public.payment_orders where id = ${id}`;
  return o.status as string;
}

// ------------------------------------------------------------
// 共用函式本身
// ------------------------------------------------------------

Deno.test('resolve_order_open_alerts：已 completed → 只標同單三種告警，別張單與金額不符不動、重跑回 0', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('A');
  const other = tradeNo('B');
  let id = '';
  let otherId = '';
  try {
    const m = (await createTestUser(client, { name: '收斂 本單' })).id;
    const n = (await createTestUser(client, { name: '收斂 別單' })).id;
    ids.push(m, n);
    id = await seedPending(sql, m, t, true);
    otherId = await seedPending(sql, n, other, true);
    assertEquals((await sql`select public.complete_paid_pending_order(${id}::uuid) as r`)[0].r, {
      outcome: 'completed',
    });
    await seedOpenAlerts(sql, id, t);
    await seedOpenAlerts(sql, otherId, other);
    // 同單但不是開通失敗：金額不符、找不到訂單——不在收斂範圍。
    await sql`select public.log_system_alert('resolveOrderFromPayUni', 'error', '金額不符',
      ${sql.json({ reason: 'amount_mismatch', merTradeNo: t })})`;
    await sql`select public.log_system_alert('reconcile-pending-payments', 'error', '查無狀態',
      ${sql.json({ reason: 'unknown_trade_status', tradeNo: t })})`;
    await sql`select public.log_system_alert('resolveOrderFromPayUni', 'error', '找不到訂單',
      ${sql.json({ reason: 'order_not_found', merTradeNo: t })})`;

    const [r1] = await sql`select public.resolve_order_open_alerts(${id}::uuid) as n`;
    assertEquals(r1.n, 3);
    assertEquals(await alertsOf(sql, id, t), [
      { source: 'complete_paid_pending_orders', reason: 'open_failed', open: false },
      { source: 'reconcile-pending-payments', reason: 'resolve_failed', open: false },
      { source: 'reconcile-pending-payments', reason: 'unknown_trade_status', open: true },
      { source: 'resolveOrderFromPayUni', reason: null, open: false },
      { source: 'resolveOrderFromPayUni', reason: 'amount_mismatch', open: true },
      { source: 'resolveOrderFromPayUni', reason: 'order_not_found', open: true },
    ]);
    assert((await alertsOf(sql, otherId, other)).every((a) => a.open), '別張單的告警不得被標');

    const [r2] = await sql`select public.resolve_order_open_alerts(${id}::uuid) as n`;
    assertEquals(r2.n, 0, '冪等');
  } finally {
    await cleanup(sql, id, t);
    await cleanup(sql, otherId, other);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('resolve_order_open_alerts：訂單仍 pending → 不標任何告警', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('P');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '收斂 未開通' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, true);
    await seedOpenAlerts(sql, id, t);
    const [r] = await sql`select public.resolve_order_open_alerts(${id}::uuid) as n`;
    assertEquals(r.n, 0);
    assert((await alertsOf(sql, id, t)).every((a) => a.open), '還沒開通，告警要留著');
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('resolve_order_open_alerts：anon／authenticated 不可執行', async () => {
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const rows = await sql`
      select role, has_function_privilege(role, ${RESOLVE_SIG}, 'execute') as can
      from unnest(array['anon', 'authenticated']) as role`;
    assertEquals(rows.map((x) => [x.role, x.can]), [['anon', false], ['authenticated', false]]);
  } finally {
    await sql.end();
  }
});

Deno.test('system_alerts：未處理告警有依 source 的部分索引（去重 exists 不掃整個 source）', async () => {
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const rows = await sql`
      select indexdef from pg_indexes
      where schemaname = 'public' and tablename = 'system_alerts'
        and indexname = 'idx_system_alerts_open_by_source'`;
    assertEquals(rows.length, 1);
    assert(String(rows[0].indexdef).includes('WHERE (resolved_at IS NULL)'), rows[0].indexdef);
  } finally {
    await sql.end();
  }
});

// ------------------------------------------------------------
// 三條收斂路徑
// ------------------------------------------------------------

Deno.test('heal 收斂：complete_paid_pending_order 開通成功 → 同單三種告警全標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('H');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '收斂 heal' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, true);
    await seedOpenAlerts(sql, id, t);
    const [r] = await sql`select public.complete_paid_pending_order(${id}::uuid) as r`;
    assertEquals(r.r.outcome, 'completed');
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [false, false, false]);
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

async function postNotify(data: Record<string, string>) {
  const encryptInfo = await encryptPayUni(data, KEY, IV);
  const hashInfo = await generatePayUniHash(encryptInfo, KEY, IV);
  const form = new FormData();
  form.set('EncryptInfo', encryptInfo);
  form.set('HashInfo', hashInfo);
  const res = await app.request('/api/webhooks/payuni/notify', { method: 'POST', body: form });
  return (await res.json()).Status as string;
}

Deno.test('notify 收斂：開通擲錯寫 process_failed → 重送成功 → 該告警標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('N');
  let id = '';
  let teardown = async () => {};
  try {
    const m = (await createTestUser(client, { name: '收斂 notify' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, false);
    const paid = { Status: 'SUCCESS', MerTradeNo: t, TradeNo: `PU-${t}`, TradeAmt: '1200' };

    teardown = await failOpen(sql, m, 'notify');
    assertEquals(await postNotify(paid), 'FAILED');
    const [a] = await sql`
      select severity, message, context from public.system_alerts
      where source = 'resolveOrderFromPayUni' and context->>'merTradeNo' = ${t}`;
    assertEquals([a.severity, a.message, a.context.kind], [
      'error',
      PROCESS_FAILED_MSG,
      'process_failed',
    ]);

    await teardown();
    teardown = async () => {};
    assertEquals(await postNotify(paid), 'SUCCESS');
    assertEquals(await orderStatus(sql, id), 'completed');
    assertEquals(await alertsOf(sql, id, t), [
      { source: 'resolveOrderFromPayUni', reason: 'process_failed', open: false },
    ]);
  } finally {
    await teardown();
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('notify 收斂：訂單早已 completed、同單仍掛著告警 → 重送 notify 時標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('C');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '收斂 已完成' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, true);
    await sql`select public.complete_paid_pending_order(${id}::uuid)`;
    await seedOpenAlerts(sql, id, t);
    assertEquals(
      await postNotify({ Status: 'SUCCESS', MerTradeNo: t, TradeNo: `PU-${t}`, TradeAmt: '1200' }),
      'SUCCESS',
    );
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [false, false, false]);
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

/** 只攔 PayUni 的請求；Supabase 的請求照常送到本機 DB（同 reconcile-converge.test.ts）。 */
async function withPayUni<T>(decrypted: Record<string, string>, fn: () => Promise<T>) {
  const encryptInfo = await encryptPayUni(decrypted, KEY, IV);
  const real = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).hostname.endsWith('payuni.com.tw')) {
      return Promise.resolve(
        new Response(JSON.stringify({ Status: 'SUCCESS', EncryptInfo: encryptInfo }), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }
    return real(input, init);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

async function runReconcile() {
  const res = await app.request('/api/internal/reconcile-pending-payments', {
    method: 'POST',
    headers: {
      'x-internal-secret': 'reconcile-converge-test-secret',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ trigger: 'manual' }),
  });
  await res.body?.cancel();
}

Deno.test('查詢＋heal 收斂（R7 P2-1）：查詢路徑開通擲錯留兩則 error → 下一輪 heal 開通 → 兩則都標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('Q');
  let id = '';
  let teardown = async () => {};
  try {
    const m = (await createTestUser(client, { name: '收斂 查詢' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, false);
    const paid = { MerTradeNo: t, TradeStatus: '1', TradeAmt: String(PRICE) };

    teardown = await failOpen(sql, m, 'query');
    await withPayUni(paid, runReconcile);
    assertEquals(await orderStatus(sql, id), 'pending');
    assertEquals(await alertsOf(sql, id, t), [
      { source: 'reconcile-pending-payments', reason: 'resolve_failed', open: true },
      { source: 'resolveOrderFromPayUni', reason: 'process_failed', open: true },
    ]);

    await teardown();
    teardown = async () => {};
    // 查詢回應已存成 SUCCESS → 這一輪由 heal pre-pass 開通（不再走查詢）。
    await withPayUni(paid, runReconcile);
    assertEquals(await orderStatus(sql, id), 'completed');
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [false, false]);
  } finally {
    await teardown();
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('查詢收斂：查詢路徑直接開通成功 → 同單既有告警標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('R');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '收斂 查詢成功' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, false);
    await seedOpenAlerts(sql, id, t);
    await withPayUni({ MerTradeNo: t, TradeStatus: '1', TradeAmt: String(PRICE) }, runReconcile);
    assertEquals(await orderStatus(sql, id), 'completed');
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [false, false, false]);
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// W8-10（獨立審查 P2-1）：寫告警之前同單已被別條路徑開通並收斂過 → 寫完補收斂
// ------------------------------------------------------------

Deno.test('對帳競態：resolveFn 失敗前同單已被開通 → 之後寫入的 resolve_failed 仍被標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('X');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '收斂 競態' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, false);
    await reconcilePendingOrders(
      client,
      (no) =>
        Promise.resolve(
          no === t
            ? {
              stillProcessing: false,
              data: { Status: 'SUCCESS', MerTradeNo: t, TradeAmt: '1200' },
            }
            : { stillProcessing: true },
        ),
      async (data) => {
        if (data.MerTradeNo !== t) return { ok: true, status: 'SUCCESS' };
        // 模擬 notify 搶先：這張單已開通、收斂也跑過了（那時 resolve_failed 還不存在）。
        await sql`update public.payment_orders set status = 'completed' where id = ${id}`;
        await sql`select public.resolve_order_open_alerts(${id}::uuid)`;
        return { ok: false, message: 'deadlock detected' };
      },
      { thresholdMinutes: 20, limit: 500, expireAfterDays: 100_000 },
    );
    assertEquals(await alertsOf(sql, id, t), [
      { source: 'reconcile-pending-payments', reason: 'resolve_failed', open: false },
    ]);
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// W8-10（獨立審查 P2-2）：正控的自動標處理走真 DB（resolveSystemAlerts＋positiveControlDbDeps）
// ------------------------------------------------------------

async function seedControlAlert(sql: Sql, reason: string, tag: string) {
  // 形狀照 logSystemAlertOnce：context = { ...context, ...dedupe }。
  await sql`select public.log_system_alert(${CONTROL_ALERT_SOURCE}, 'error', ${tag},
    ${sql.json({ tradeNo: tag, reason })})`;
}

async function controlAlertOpen(sql: Sql, tag: string) {
  const rows = await sql`select resolved_at is null as open from public.system_alerts
    where source = ${CONTROL_ALERT_SOURCE} and message = ${tag}`;
  return rows.map((r) => r.open as boolean);
}

function controlDeps(sample: { tradeNo: string; completedAt: string }, production: boolean) {
  return {
    ...positiveControlDbDeps(adminClient),
    latest: () => Promise.resolve(null),
    pickSample: () => Promise.resolve(sample),
    query: (no: string) =>
      Promise.resolve({
        raw: { Status: 'SUCCESS', EncryptInfo: 'x' },
        decrypted: { Result: JSON.stringify([{ MerTradeNo: no, TradeStatus: '1' }]) },
      }),
    alertOnce: () => Promise.resolve(),
    resolveAlerts: resolveSystemAlerts,
    production,
    now: () => new Date(),
  };
}

async function cleanupControl(sql: Sql, sampleNo: string, tags: string[]) {
  await sql`delete from public.system_alerts
    where source = ${CONTROL_ALERT_SOURCE} and message in ${sql(tags)}`;
  await sql`delete from public.payuni_query_controls where trade_no = ${sampleNo}`;
}

Deno.test('正控收斂（真 DB）：本輪 success → 未處理的 control_failed 標掉、sample_stale 不動', async () => {
  const sql = postgres(DB_URL, { max: 1 });
  const sampleNo = tradeNo('S');
  const failTag = `s2-ctrl-failed-${sampleNo}`;
  const staleTag = `s2-ctrl-stale-${sampleNo}`;
  try {
    await seedControlAlert(sql, 'control_failed', failTag);
    await seedControlAlert(sql, 'sample_stale', staleTag);
    const old = new Date(Date.now() - 15 * 24 * 3_600_000).toISOString();
    const s = await runPositiveControl(controlDeps({ tradeNo: sampleNo, completedAt: old }, true));
    assertEquals(s.outcome, 'success');
    assertEquals(await controlAlertOpen(sql, failTag), [false]);
    assertEquals(
      await controlAlertOpen(sql, staleTag),
      [true],
      '正式站樣本仍舊，sample_stale 留著',
    );
  } finally {
    await cleanupControl(sql, sampleNo, [failTag, staleTag]);
    await sql.end();
  }
});

Deno.test('正控收斂（真 DB）：sandbox 樣本超過 14 天 → 既有 sample_stale 標掉', async () => {
  const sql = postgres(DB_URL, { max: 1 });
  const sampleNo = tradeNo('T');
  const staleTag = `s2-ctrl-stale-${sampleNo}`;
  try {
    await seedControlAlert(sql, 'sample_stale', staleTag);
    const old = new Date(Date.now() - 15 * 24 * 3_600_000).toISOString();
    await runPositiveControl(controlDeps({ tradeNo: sampleNo, completedAt: old }, false));
    assertEquals(await controlAlertOpen(sql, staleTag), [false]);
  } finally {
    await cleanupControl(sql, sampleNo, [staleTag]);
    await sql.end();
  }
});

// ------------------------------------------------------------
// W9-7：對帳迴圈 catch(e) 寫的 reconcile-pending-payments warning（查詢／收斂擲例外）。
// 原本 context 只有 { tradeNo, error }，resolve_order_open_alerts 不認 → 同單開通後殘留。
// 新列帶 kind=reconcile_exception；只標同單這一種，整批失敗與其他寫入失敗告警不動。
// ------------------------------------------------------------

/** 對帳一輪：tradeNos 內的單在查詢時執行 before（可選）後擲錯，其他單一律「還在處理」。 */
async function reconcileThrowing(
  client: ReturnType<typeof adminClient>,
  tradeNos: string[],
  before?: (no: string) => Promise<void>,
) {
  await reconcilePendingOrders(
    client,
    async (no) => {
      if (!tradeNos.includes(no)) return { stillProcessing: true };
      if (before) await before(no);
      throw new Error('PayUni query fetch failed');
    },
    () => Promise.resolve({ ok: true, status: 'SUCCESS' }),
    { thresholdMinutes: 20, limit: 500, expireAfterDays: 100_000 },
  );
}

Deno.test('對帳例外告警：查詢擲錯留 warning → 同單之後開通即標掉，別單與非例外告警不動', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('E');
  const other = tradeNo('F');
  const hour = `W97-${t}`;
  let id = '';
  let otherId = '';
  try {
    const m = (await createTestUser(client, { name: '例外 本單' })).id;
    const n = (await createTestUser(client, { name: '例外 別單' })).id;
    ids.push(m, n);
    id = await seedPending(sql, m, t, false);
    otherId = await seedPending(sql, n, other, false);
    await reconcileThrowing(client, [t, other]);
    // 非例外的同單告警（寫入失敗形狀）與整批失敗告警（無單號）：都不該被收斂。
    await sql`select public.log_system_alert('reconcile-pending-payments', 'warning', 'x',
      ${sql.json({ tradeNo: t, error: '記錄 reconcile_unknown_at 失敗: x' })})`;
    await sql`select public.log_system_alert('reconcile-pending-payments', 'error', 'x',
      ${sql.json({ reason: 'query_all_failed', hour })})`;
    assertEquals(await alertsOf(sql, id, t), [
      { source: 'reconcile-pending-payments', reason: 'reconcile_exception', open: true },
      { source: 'reconcile-pending-payments', reason: null, open: true },
    ]);

    await sql`update public.payment_orders set status = 'completed' where id = ${id}`;
    await sql`select public.resolve_order_open_alerts(${id}::uuid)`;
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [false, true]);
    assertEquals((await alertsOf(sql, otherId, other)).map((a) => a.open), [true]);
    const [batch] = await sql`select resolved_at is null as open from public.system_alerts
      where context->>'hour' = ${hour}`;
    assertEquals(batch.open, true);
  } finally {
    await sql`delete from public.system_alerts where context->>'hour' = ${hour}`;
    await cleanup(sql, id, t);
    await cleanup(sql, otherId, other);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('對帳例外告警：擲錯前同單已被開通並收斂 → 寫完補收斂仍標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('G');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '例外 競態' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, false);
    await reconcileThrowing(client, [t], async () => {
      // 模擬 notify 搶先：這張單已開通、收斂也跑過了（那時例外告警還不存在）。
      await sql`update public.payment_orders set status = 'completed' where id = ${id}`;
      await sql`select public.resolve_order_open_alerts(${id}::uuid)`;
    });
    assertEquals(await alertsOf(sql, id, t), [
      { source: 'reconcile-pending-payments', reason: 'reconcile_exception', open: false },
    ]);
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 第 10 波 S2（R9 §6.3 nit）：reconcile_exception warning 在同單轉 expired／failed 時也要收斂。
// 只收斂這一種：其他開通失敗告警在非 completed 單上不動；pending 單一律不動。
// ------------------------------------------------------------

Deno.test('resolve_order_open_alerts：單 expired／failed → 只標 reconcile_exception，其餘不動', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const made: Array<[string, string]> = [];
  try {
    for (const status of ['pending', 'expired', 'failed']) {
      const m = (await createTestUser(client, { name: `終態 ${status}` })).id;
      ids.push(m);
      const t = tradeNo('X');
      const id = await seedPending(sql, m, t, false);
      made.push([id, t]);
      await sql`select public.log_system_alert('reconcile-pending-payments', 'warning', 'x',
        ${sql.json({ kind: 'reconcile_exception', tradeNo: t, error: 'boom' })})`;
      await sql`select public.log_system_alert('reconcile-pending-payments', 'error', 'x',
        ${sql.json({ reason: 'resolve_failed', tradeNo: t })})`;
      await sql`update public.payment_orders set status = ${status} where id = ${id}`;
      await sql`select public.resolve_order_open_alerts(${id}::uuid)`;
      const open = (await alertsOf(sql, id, t)).map((a) => [a.reason, a.open]);
      assertEquals(
        open,
        status === 'pending'
          ? [['reconcile_exception', true], ['resolve_failed', true]]
          : [['reconcile_exception', false], ['resolve_failed', true]],
        status,
      );
    }
  } finally {
    for (const [id, t] of made) await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('對帳例外告警：同單之後被對帳標 expired → 例外 warning 自動標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('Y');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '例外 轉 expired' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, false);
    await reconcileThrowing(client, [t]);
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [true]);
    await reconcilePendingOrders(
      client,
      () => Promise.resolve({ stillProcessing: true }),
      () => Promise.resolve({ ok: true, status: 'SUCCESS' }),
      { thresholdMinutes: 20, limit: 500, expireAfterDays: 0.001 },
    );
    assertEquals(await orderStatus(sql, id), 'expired');
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [false]);
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('對帳例外告警：同單之後對帳判定 failed → 例外 warning 自動標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('Z');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '例外 轉 failed' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, false);
    await reconcileThrowing(client, [t]);
    await reconcilePendingOrders(
      client,
      // deno-lint-ignore no-explicit-any
      (no) => Promise.resolve(no === t ? { data: {} } : { stillProcessing: true }) as any,
      async () => {
        await sql`update public.payment_orders set status = 'failed' where id = ${id}`;
        return { ok: true, status: 'FAILED' };
      },
      { thresholdMinutes: 20, limit: 500, expireAfterDays: 100_000 },
    );
    assertEquals(await orderStatus(sql, id), 'failed');
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [false]);
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('對帳例外告警：之後 notify 回失敗通知把同單轉 failed → 例外 warning 標掉', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  const t = tradeNo('N');
  let id = '';
  try {
    const m = (await createTestUser(client, { name: '例外 notify 失敗' })).id;
    ids.push(m);
    id = await seedPending(sql, m, t, false);
    await reconcileThrowing(client, [t]);
    assertEquals((await alertsOf(sql, id, t)).map((a) => a.open), [true]);
    await postNotify({ Status: 'FAIL', MerTradeNo: t, Message: '授權失敗' });
    assertEquals(await orderStatus(sql, id), 'failed');
    assertEquals(
      (await alertsOf(sql, id, t)).filter((a) => a.reason === 'reconcile_exception')
        .map((a) => a.open),
      [false],
    );
  } finally {
    await cleanup(sql, id, t);
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});
