// ============================================================
// 業主裁「不補」的獎金，系統要記住（第 11 波 S4；W10-15）
//
// 被首次發獎閘門擋下的事件裁「不補」後，推薦資料之後修好（例如推薦人自己續約、推薦連結恢復一致），自癒不得再把
// 三代獎金發出去；推薦碼、推薦連結、任務計數與推薦王照常補。裁決以事件（訂閱或任務續約）為鍵，存在
// referral_reward_rulings；告警「標記已處理」不等於裁「不補」。
// ============================================================
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import postgres from 'npm:postgres@3';
import {
  adminClient,
  createTestUser,
  deleteTestUsers,
  getActiveReferralCode,
  payForUser,
} from './test-helpers.ts';

const DB_URL = Deno.env.get('SUPABASE_DB_URL') ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

type Client = ReturnType<typeof adminClient>;
type Sql = postgres.Sql;
interface Ctx {
  client: Client;
  sql: Sql;
  ids: string[];
}

const connect = () => postgres(DB_URL, { max: 1, onnotice: () => {} });

async function withDb(run: (c: Ctx) => Promise<void>) {
  const c: Ctx = { client: adminClient(), sql: connect(), ids: [] };
  try {
    await run(c);
  } finally {
    await c.sql.end();
    await deleteTestUsers(c.client, c.ids);
  }
}

function tradeNo20(): string {
  return `S4${crypto.randomUUID().replaceAll('-', '').slice(0, 18).toUpperCase()}`;
}

/** 由上而下建一條已付款的推薦鏈，回傳 [三代, 二代, 一代]。 */
async function uplines({ client, ids }: Ctx, tag: string): Promise<[string, string, string]> {
  const out: string[] = [];
  for (const g of ['三代', '二代', '一代']) {
    const up = out.at(-1);
    const u = await createTestUser(client, {
      name: `${tag} ${g}`,
      ...(up ? { referredByCode: await getActiveReferralCode(client, up) } : {}),
    });
    ids.push(u.id);
    assertEquals((await payForUser(client, u.id)).error, null, `前置：${tag} ${g} 付款`);
    out.push(u.id);
  }
  return out as [string, string, string];
}

async function payer({ client, ids }: Ctx, tag: string, r1: string): Promise<string> {
  const u = await createTestUser(client, {
    name: `${tag} 付款人`,
    referredByCode: await getActiveReferralCode(client, r1),
  });
  ids.push(u.id);
  return u.id;
}

/** 第 1 代的會員資料推薦人仍在、推薦連結消失＝referrer_mismatch。 */
const dropEdge = (sql: Sql, id: string) =>
  sql`delete from public.referral_edges where referee_user_id = ${id}::uuid`;

async function pay({ client, sql }: Ctx, user: string) {
  const trade = tradeNo20();
  assertEquals((await payForUser(client, user, { tradeNo: trade })).error, null);
  const [s] = await sql`
    select id from public.subscriptions where payment_transaction_id = ${trade}`;
  return { trade, sub: s.id as string };
}

/** 付款被擋：回傳上游、付款人、訂閱、單號與那則告警。 */
async function gatedPayment(c: Ctx, tag: string) {
  const [r3, r2, r1] = await uplines(c, tag);
  const x = await payer(c, tag, r1);
  await dropEdge(c.sql, r1);
  const { trade, sub } = await pay(c, x);
  const alerts = await gatedAlerts(c.sql, x);
  assertEquals(alerts.length, 1, '前置：付款被擋、一則告警');
  assertEquals(await rewards(c.sql, { sub }), [], '前置：三代未發');
  return { r3, r2, r1, x, trade, sub, alert: alerts[0].id as string };
}

/** 任務續約被擋。 */
async function gatedClaim(c: Ctx, tag: string) {
  const [r3, r2, r1] = await uplines(c, tag);
  const x = await payer(c, tag, r1);
  await pay(c, x);
  await dropEdge(c.sql, r1);
  const [{ id: claim }] = await c.sql`
    insert into public.referral_king_rewards (user_id, month_key, round_ordinal, status, granted_at)
    values (${x}::uuid, '2099-01', 1, 'unclaimed', now()) returning id`;
  const { data } = await c.client.rpc('claim_referral_king_reward', {
    p_user_id: x,
    p_reward_id: claim,
  });
  assertEquals(data?.success, true);
  const alerts = await gatedAlerts(c.sql, x);
  assertEquals(alerts.length, 1, '前置：任務續約被擋、一則告警');
  return { r3, r2, r1, x, claim: claim as string, alert: alerts[0].id as string };
}

async function gatedAlerts(sql: Sql, referee: string) {
  return await sql`
    select id, resolved_at from public.system_alerts
    where context->>'kind' = 'reward_gated' and context->>'referee' = ${referee}
    order by created_at`;
}

async function rewards(sql: Sql, ev: { sub?: string; claim?: string }) {
  const rows = await sql`
    select generation, user_id from public.reward_transactions
    where type = 'referral_reward'
      and (subscription_id = ${ev.sub ?? null}::uuid or source_claim_id = ${ev.claim ?? null}::uuid)
    order by generation`;
  return rows.map((r) => [r.generation as number, r.user_id as string]);
}

async function rule(sql: Sql, alert: string, identifier: string, note = '測試：業主裁不補') {
  const [r] = await sql`
    select public.rule_reward_no_pay(${alert}::uuid, ${identifier}, ${note}) as out`;
  return r.out as Record<string, unknown>;
}

async function rulings(sql: Sql, referee: string) {
  return await sql`
    select id, subscription_id, claim_id, note, revoked_at, revoke_note
    from public.referral_reward_rulings where referee_user_id = ${referee}::uuid
    order by created_at`;
}

async function repairPayments({ client }: Ctx, user: string) {
  const { data, error } = await client.rpc('repair_orphaned_payments', { p_user_id: user });
  assertEquals(error, null);
  return data as { candidates_found: number; repaired_count: number; failed: unknown[] };
}

async function repairClaims({ client }: Ctx, user: string) {
  const { data, error } = await client.rpc('repair_orphaned_claim_rewards', { p_user_id: user });
  assertEquals(error, null);
  return data as { candidates_found: number; repaired_count: number };
}

/** 執行並回傳 SQLSTATE＋訊息；沒擲錯回 null。 */
async function errorOf(p: Promise<unknown>) {
  try {
    await p;
    return null;
  } catch (e) {
    const { code, message } = e as { code?: string; message: string };
    return { code, message };
  }
}

const restoreEdge = (sql: Sql, referee: string, referrer: string) =>
  sql`insert into public.referral_edges (referee_user_id, referrer_user_id)
      values (${referee}::uuid, ${referrer}::uuid)`;

/** 等另一條連線卡在鎖上。 */
async function waitBlocked(sql: Sql, pid: number) {
  for (let i = 0; i < 100; i++) {
    const [r] = await sql`select cardinality(pg_blocking_pids(${pid})) as n`;
    if (r.n > 0) return;
    await new Promise((ok) => setTimeout(ok, 20));
  }
  throw new Error('2 秒內沒等到對方卡鎖');
}
const pidOf = async (sql: Sql) => (await sql`select pg_backend_pid() as pid`)[0].pid as number;

// ------------------------------------------------------------
// 1. 裁「不補」之後（R10 P2-1 實測情境）
// ------------------------------------------------------------

Deno.test('rule_reward_no_pay：裁不補後推薦人續約使連結恢復 → 自癒不發三代、其餘照補', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, sub, alert } = await gatedPayment(c, 'NP1');
    const out = await rule(c.sql, alert, trade);
    assertEquals([out.already_ruled, out.identifier], [false, trade]);
    const [a] = await gatedAlerts(c.sql, x);
    assert(a.resolved_at, '裁決同時把被擋告警標處理');

    // 連結恢復：推薦人自己再付一次款，沒有人動資料。
    assertEquals((await payForUser(c.client, r1)).error, null);
    const [e] = await c.sql`
      select referrer_user_id as r from public.referral_edges where referee_user_id = ${r1}::uuid`;
    assertEquals(e.r, r2, '前置：連結已恢復一致');

    // 弄缺其餘周邊，確認已裁事件仍會把它們補回來。
    await c.sql`delete from public.referral_codes where user_id = ${x}::uuid`;
    await dropEdge(c.sql, x);
    await c.sql`delete from public.referral_pair_history where referee_user_id = ${x}::uuid`;
    await c.sql`delete from public.task_progress where user_id = ${r1}::uuid`;
    assertEquals((await repairPayments(c, x)).candidates_found, 1);

    assertEquals(await rewards(c.sql, { sub }), [], '已裁不補：三代不得發');
    const [rest] = await c.sql`
      select
        (select count(*)::int from public.referral_codes
          where user_id = ${x}::uuid and status = 'active') as code,
        (select referrer_user_id from public.referral_edges
          where referee_user_id = ${x}::uuid) as edge,
        (select total_referrals from public.task_progress where user_id = ${r1}::uuid) as task`;
    assertEquals([rest.code, rest.edge, rest.task], [1, r1, 1]);
    assertEquals((await repairPayments(c, x)).candidates_found, 0, '補齊後不再每次重跑');
    assertEquals((await gatedAlerts(c.sql, x)).length, 1, '不得再寫被擋告警');
  }));

Deno.test('rule_reward_no_pay：已裁事件只缺推薦連結或任務配對其一 → 自癒仍補', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, sub, alert } = await gatedPayment(c, 'NP1b');
    await rule(c.sql, alert, trade);
    await restoreEdge(c.sql, r1, r2);

    await dropEdge(c.sql, x);
    assertEquals((await repairPayments(c, x)).candidates_found, 1, '只缺推薦連結');
    await c.sql`delete from public.referral_pair_history where referee_user_id = ${x}::uuid`;
    assertEquals((await repairPayments(c, x)).candidates_found, 1, '只缺任務配對');
    const [h] = await c.sql`
      select count(*)::int as n from public.referral_pair_history
      where referee_user_id = ${x}::uuid and referrer_user_id = ${r1}::uuid`;
    assertEquals(h.n, 1);
    assertEquals(await rewards(c.sql, { sub }), []);
  }));

Deno.test('rule_reward_no_pay：任務續約裁不補後連結恢復 → 自癒不發三代', () =>
  withDb(async (c) => {
    const { r1, r2, x, claim, alert } = await gatedClaim(c, 'NP2');
    await rule(c.sql, alert, claim);
    await restoreEdge(c.sql, r1, r2);
    assertEquals(await repairClaims(c, x), { candidates_found: 0, repaired_count: 0 });
    assertEquals(await rewards(c.sql, { claim }), []);
  }));

Deno.test('pay_referral_generations：已裁不補 → 回傳 no_pay_ruling、不寫失敗告警', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, sub, alert } = await gatedPayment(c, 'NP3');
    await rule(c.sql, alert, trade);
    await restoreEdge(c.sql, r1, r2);
    const alertCount = async () =>
      (await c.sql`select count(*)::int as n from public.system_alerts`)[0].n;
    const before = await alertCount();
    const [p] = await c.sql`
      select public.pay_referral_generations(${x}::uuid, 100, ${sub}::uuid, null, '') as out`;
    assertEquals(p.out, ['no_pay_ruling']);
    const [s] = await c.sql`
      select public.apply_referral_side_effects(${x}::uuid, ${sub}::uuid,
        (select completed_at from public.payment_orders where transaction_id = ${trade})) as out`;
    assertEquals(s.out.applied, ['no_pay_ruling'], '呼叫端看得出是裁決不發');
    assertEquals(await alertCount(), before);

    // 正常沒有推薦人：維持空陣列，與裁決不發分得開。
    const [n] = await c.sql`
      select public.pay_referral_generations(
        (select id from public.profiles where id = ${c.ids[0]}::uuid), 100,
        gen_random_uuid(), null, '') as out`;
    assertEquals(n.out, []);
  }));

Deno.test('log_referral_reward_gated：已裁不補的事件再被擋 → 不再寫告警', () =>
  withDb(async (c) => {
    const { x, trade, sub, alert } = await gatedPayment(c, 'NP4');
    await rule(c.sql, alert, trade);
    await c.sql`
      select public.apply_referral_side_effects(${x}::uuid, ${sub}::uuid,
        (select completed_at from public.payment_orders where transaction_id = ${trade}))`;
    assertEquals((await gatedAlerts(c.sql, x)).length, 1);
  }));

// ------------------------------------------------------------
// 2. 不該受影響的
// ------------------------------------------------------------

Deno.test('repair_orphaned_payments：告警只標已處理、沒有裁決 → 資料修好後照舊補三代', () =>
  withDb(async (c) => {
    const { r1, r2, r3, x, sub, alert } = await gatedPayment(c, 'NP5');
    await c.sql`update public.system_alerts set resolved_at = now() where id = ${alert}::uuid`;
    await restoreEdge(c.sql, r1, r2);
    assertEquals((await repairPayments(c, x)).repaired_count, 1);
    assertEquals(await rewards(c.sql, { sub }), [[1, r1], [2, r2], [3, r3]]);
  }));

Deno.test('rule_reward_no_pay：同一會員的其他付款 → 沒裁的照補、之後的照發', () =>
  withDb(async (c) => {
    const { r1, r2, r3, x, trade, sub, alert } = await gatedPayment(c, 'NP6');
    const second = await pay(c, x); // 同樣被擋、沒有裁
    await rule(c.sql, alert, trade);
    await restoreEdge(c.sql, r1, r2);
    const all = [[1, r1], [2, r2], [3, r3]];
    const third = await pay(c, x);
    assertEquals(await rewards(c.sql, { sub: third.sub }), all, '之後的付款照發');
    await repairPayments(c, x);
    assertEquals(await rewards(c.sql, { sub: second.sub }), all, '沒裁的那筆照補');
    assertEquals(await rewards(c.sql, { sub }), [], '只有裁過的不補');
  }));

// ------------------------------------------------------------
// 3. 撤回
// ------------------------------------------------------------

Deno.test('revoke_reward_no_pay：付款撤回後 → 自癒補三代、裁決紀錄保留', () =>
  withDb(async (c) => {
    const { r1, r2, r3, x, trade, sub, alert } = await gatedPayment(c, 'NP7');
    const { ruling_id } = await rule(c.sql, alert, trade);
    const blocked = await c.sql`
      select public.revoke_reward_no_pay(${ruling_id as string}::uuid, 'WRONG', '改裁') as out`
      .then(() => null, (e) => e.code);
    assertEquals(blocked, 'U11R1', '單號不符不得撤回');
    const [w] = await c.sql`
      select public.revoke_reward_no_pay(${ruling_id as string}::uuid, ${trade}, '改裁補發') as out`;
    assertEquals(w.out.gate_now, 'referrer_mismatch', '回報目前仍被擋，自癒還不會補');
    const [row] = await rulings(c.sql, x);
    assert(row.revoked_at);
    assertEquals(row.revoke_note, '改裁補發');
    const again = await errorOf(c.sql`
      select public.revoke_reward_no_pay(${ruling_id as string}::uuid, ${trade}, '再撤一次')`);
    assertEquals(again?.code, 'U11R1');

    await restoreEdge(c.sql, r1, r2);
    await repairPayments(c, x);
    assertEquals(await rewards(c.sql, { sub }), [[1, r1], [2, r2], [3, r3]]);
  }));

Deno.test('revoke_reward_no_pay：任務續約撤回後 → 自癒補三代；撤回後可再裁', () =>
  withDb(async (c) => {
    const { r1, r2, r3, x, claim, alert } = await gatedClaim(c, 'NP8');
    const first = await rule(c.sql, alert, claim);
    await c.sql`select public.revoke_reward_no_pay(${first
      .ruling_id as string}::uuid, ${claim}, '改裁')`;
    const second = await rule(c.sql, alert, claim);
    assert(second.ruling_id !== first.ruling_id);
    await c.sql`select public.revoke_reward_no_pay(${second
      .ruling_id as string}::uuid, ${claim}, '補')`;
    assertEquals((await rulings(c.sql, x)).length, 2);
    await restoreEdge(c.sql, r1, r2);
    assertEquals((await repairClaims(c, x)).repaired_count, 1);
    assertEquals(await rewards(c.sql, { claim }), [[1, r1], [2, r2], [3, r3]]);
  }));

// ------------------------------------------------------------
// 4. 防呆：對不上就什麼都不寫
// ------------------------------------------------------------

Deno.test('rule_reward_no_pay：單號不符、沒寫原因、查無告警 → 拒絕且不寫入', () =>
  withDb(async (c) => {
    const { x, trade, sub, alert } = await gatedPayment(c, 'NP9');
    const cases: [string, string, string][] = [
      [alert, tradeNo20(), '打錯單號'],
      [alert, sub, '查得到單號時不收訂閱 id'],
      [alert, '', '空白單號'],
      [alert, trade, '  '],
      [crypto.randomUUID(), trade, '查無告警'],
    ];
    for (const [a, no, note] of cases) {
      assertEquals((await errorOf(rule(c.sql, a, no, note)))?.code, 'U11R1', note);
    }
    assertEquals((await rulings(c.sql, x)).length, 0);
    assertEquals((await gatedAlerts(c.sql, x))[0].resolved_at, null, '告警維持未處理');
  }));

Deno.test('rule_reward_no_pay：已有任一代獎金或不是被擋告警 → 拒絕且不寫入', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, sub, alert } = await gatedPayment(c, 'NP10');
    // 同一事件的「發放失敗」告警：屬於應發，不收。
    await c.sql`select public.log_referral_reward_failure('pay_referral_generations', ${x}::uuid, 1,
      ${r1}::uuid, 100, ${sub}::uuid, null, '40P01', 'deadlock')`;
    const [f] = await c.sql`
      select id from public.system_alerts
      where source = 'pay_referral_generations' and context->>'referee' = ${x}`;
    const wrongKind = await errorOf(rule(c.sql, f.id, trade));
    assertEquals(wrongKind?.code, 'U11R1');

    await restoreEdge(c.sql, r1, r2);
    await repairPayments(c, x);
    const paid = await errorOf(rule(c.sql, alert, trade));
    assertEquals(paid?.code, 'U11R1');
    assertMatch(paid!.message, /已有獎金/);
    assertEquals((await rulings(c.sql, x)).length, 0);
    assertEquals((await gatedAlerts(c.sql, x))[0].resolved_at, null);
  }));

Deno.test('rule_reward_no_pay：同事件多則告警、已標處理後補記、重複執行 → 一筆裁決', () =>
  withDb(async (c) => {
    const { x, trade, sub, alert } = await gatedPayment(c, 'NP11');
    await c.sql`update public.system_alerts set resolved_at = now() where id = ${alert}::uuid`;
    await c
      .sql`select public.log_referral_reward_gated(${x}::uuid, ${sub}::uuid, 'gate_error', null)`;
    assertEquals((await gatedAlerts(c.sql, x)).length, 2, '前置：同事件兩則');
    const first = await rule(c.sql, alert, trade);
    const again = await rule(c.sql, alert, trade, '重跑');
    assertEquals([again.already_ruled, again.ruling_id], [true, first.ruling_id]);
    assertEquals((await rulings(c.sql, x)).length, 1);
    assert((await gatedAlerts(c.sql, x)).every((a) => a.resolved_at), '兩則都標處理');
  }));

Deno.test('reward_ruling_preview：裁決前預覽 → 列出會員、付款、原因、已發獎金與裁決', () =>
  withDb(async (c) => {
    const { x, trade, sub, alert } = await gatedPayment(c, 'NP12');
    const [p] = await c.sql`select * from public.reward_ruling_preview(${alert}::uuid)`;
    assertEquals(
      [p.referee_user_id, p.referee_name, p.identifier, p.subscription_id, p.paid_amount],
      [x, 'NP12 付款人', trade, sub, 1200],
    );
    assertEquals([p.gated_reason, p.gate_now], ['referrer_mismatch', 'referrer_mismatch']);
    assertEquals([p.existing_rewards, p.active_ruling_id], [[], null]);
    assert(p.event_at instanceof Date);
    const { ruling_id } = await rule(c.sql, alert, trade);
    const [q] = await c.sql`select * from public.reward_ruling_preview(${alert}::uuid)`;
    assertEquals(q.active_ruling_id, ruling_id);
  }));

// ------------------------------------------------------------
// 5. 發獎逾時（W11-9）：只有目前仍被擋的才收
// ------------------------------------------------------------

/** 模擬「周邊整段逾時回滾」：刪掉周邊寫入、只留逾時告警。 */
async function timedOutPayment(c: Ctx, tag: string) {
  const g = await gatedPayment(c, tag);
  await c.sql`delete from public.system_alerts where id = ${g.alert}::uuid`;
  await dropEdge(c.sql, g.x);
  await c.sql`delete from public.referral_pair_history where referee_user_id = ${g.x}::uuid`;
  await c.sql`delete from public.task_progress where user_id = ${g.r1}::uuid`;
  const [a] = await c.sql`
    insert into public.system_alerts (source, severity, message, context)
    values ('process_successful_payment', 'error', '【獎金可能未發・請開 Claude 核對】',
      jsonb_build_object('trade_no', ${g.trade}::text, 'user_id', ${g.x}::uuid,
        'subscription_id', ${g.sub}::uuid, 'sqlstate', '57014')) returning id`;
  return { ...g, alert: a.id as string };
}

const alertOpen = async (sql: Sql, id: string) =>
  (await sql`select resolved_at is null as o from public.system_alerts where id = ${id}::uuid`)[0]
    .o;

Deno.test('rule_reward_no_pay：發獎逾時且仍被擋 → 收；之後任務與連結仍補、逾時告警留著', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, sub, alert } = await timedOutPayment(c, 'NP13');
    await rule(c.sql, alert, trade);
    assertEquals(await alertOpen(c.sql, alert), true, '任務／連結還沒核對，不能順手標處理');
    await restoreEdge(c.sql, r1, r2);
    await repairPayments(c, x);
    assertEquals(await rewards(c.sql, { sub }), []);
    const [t] = await c.sql`
      select total_referrals as n from public.task_progress where user_id = ${r1}::uuid`;
    assertEquals(t.n, 1);
  }));

Deno.test('rule_reward_no_pay：發獎逾時但閘門放行或閘門擲錯 → 拒絕', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, alert } = await timedOutPayment(c, 'NP14');
    const rollback = new Error('rollback');
    await c.sql.begin(async (t) => {
      const tx = t as unknown as Sql;
      await tx.unsafe(`create or replace function public.referral_event_gate(
          p_user uuid, p_at timestamptz, p_recipients uuid[]) returns text language plpgsql stable
        as $$ begin raise exception 'S4 閘門故障注入'; end $$`);
      const r = await (tx as unknown as postgres.TransactionSql)
        .savepoint((sp) => rule(sp as unknown as Sql, alert, trade))
        .then(() => null, (e) => e);
      assertEquals(r?.code, 'U11R1', '閘門擲錯不可當成不放行');
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });

    await restoreEdge(c.sql, r1, r2);
    assertEquals((await errorOf(rule(c.sql, alert, trade)))?.code, 'U11R1', '閘門放行＝應補');
    assertEquals((await rulings(c.sql, x)).length, 0);
  }));

// ------------------------------------------------------------
// 6. 並發
// ------------------------------------------------------------

Deno.test('rule_reward_no_pay：裁決先取鎖、自癒在後 → 自癒看得到裁決、不發', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, sub, alert } = await gatedPayment(c, 'NP15');
    await restoreEdge(c.sql, r1, r2);
    const other = connect();
    try {
      const pid = await pidOf(other);
      let heal: Promise<unknown> | undefined;
      await c.sql.begin(async (t) => {
        const tx = t as unknown as Sql;
        await rule(tx, alert, trade);
        heal = other`select public.repair_orphaned_payments(${x}::uuid)`.execute();
        await waitBlocked(tx, pid);
      });
      await heal;
      assertEquals(await rewards(c.sql, { sub }), []);
    } finally {
      await other.end();
    }
  }));

Deno.test('rule_reward_no_pay：自癒先發、裁決在後 → 裁決拒絕、不留寫入', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, sub, alert } = await gatedPayment(c, 'NP16');
    await restoreEdge(c.sql, r1, r2);
    const other = connect();
    try {
      const pid = await pidOf(other);
      let ruled: ReturnType<typeof errorOf> | undefined;
      await c.sql.begin(async (t) => {
        const tx = t as unknown as Sql;
        await tx`select public.repair_orphaned_payments(${x}::uuid)`;
        ruled = errorOf(rule(other, alert, trade));
        await waitBlocked(tx, pid);
      });
      assertEquals((await ruled)?.code, 'U11R1');
      assertEquals((await rewards(c.sql, { sub })).length, 3);
      assertEquals((await rulings(c.sql, x)).length, 0);
    } finally {
      await other.end();
    }
  }));

Deno.test('rule_reward_no_pay：任務續約裁決先取鎖、自癒在後 → 自癒不發', () =>
  withDb(async (c) => {
    const { r1, r2, x, claim, alert } = await gatedClaim(c, 'NP17');
    await restoreEdge(c.sql, r1, r2);
    const other = connect();
    try {
      const pid = await pidOf(other);
      let heal: Promise<unknown> | undefined;
      await c.sql.begin(async (t) => {
        const tx = t as unknown as Sql;
        await rule(tx, alert, claim);
        heal = other`select public.repair_orphaned_claim_rewards(${x}::uuid)`.execute();
        await waitBlocked(tx, pid);
      });
      await heal;
      assertEquals(await rewards(c.sql, { claim }), []);
    } finally {
      await other.end();
    }
  }));

/** 建單後在交易內開通，讓呼叫端控制何時提交。 */
async function payInTx(tx: Sql, user: string) {
  const trade = tradeNo20();
  await tx`insert into public.payment_orders (user_id, amount, status, payment_method, transaction_id)
           values (${user}::uuid, 1200, 'pending', 'payuni', ${trade})`;
  await tx`select public.process_successful_payment(${user}::uuid, ${trade}, ${trade},
             '{"Status":"SUCCESS"}'::jsonb)`;
  return trade;
}

Deno.test('rule_reward_no_pay：首次付款發獎還沒提交 → 查無告警、不寫入；提交後可裁', () =>
  withDb(async (c) => {
    const [, , r1] = await uplines(c, 'NP18');
    const x = await payer(c, 'NP18', r1);
    await dropEdge(c.sql, r1);
    const other = connect();
    try {
      let trade = '';
      let alert = '';
      await c.sql.begin(async (t) => {
        const tx = t as unknown as Sql;
        trade = await payInTx(tx, x);
        alert = (await gatedAlerts(tx, x))[0].id;
        assertEquals((await errorOf(rule(other, alert, trade)))?.code, 'U11R1');
      });
      assertEquals((await rulings(c.sql, x)).length, 0);
      assertEquals((await rule(c.sql, alert, trade)).already_ruled, false);
    } finally {
      await other.end();
    }
  }));

Deno.test('rule_reward_no_pay：同會員另一筆付款正在開通 → 等鎖逾時明確報錯、不寫入', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, alert } = await gatedPayment(c, 'NP19');
    await restoreEdge(c.sql, r1, r2);
    const other = connect();
    try {
      await c.sql.begin(async (t) => {
        const tx = t as unknown as Sql;
        await payInTx(tx, x);
        const e = await errorOf(rule(other, alert, trade));
        assertEquals(e?.code, '55P03');
        assertMatch(e!.message, /沒有寫入.*稍後重跑/);
      });
      assertEquals((await rulings(c.sql, x)).length, 0);
      assertEquals((await gatedAlerts(c.sql, x))[0].resolved_at, null);
      await rule(c.sql, alert, trade);
    } finally {
      await other.end();
    }
  }));

Deno.test('rule_reward_no_pay：告警列被占住 → 等鎖逾時的訊息提到告警、不寫入', () =>
  withDb(async (c) => {
    const { x, trade, alert } = await gatedPayment(c, 'NP30');
    const other = connect();
    try {
      await c.sql.begin(async (t) => {
        const tx = t as unknown as Sql;
        await tx`select 1 from public.system_alerts where id = ${alert}::uuid for update`;
        const e = await errorOf(rule(other, alert, trade));
        assertEquals(e?.code, '55P03');
        assertMatch(e!.message, /會員或告警.*沒有寫入.*稍後重跑/);
      });
      assertEquals((await rulings(c.sql, x)).length, 0);
      assertEquals((await gatedAlerts(c.sql, x))[0].resolved_at, null);
    } finally {
      await other.end();
    }
  }));

Deno.test('rule_reward_no_pay：裁決先取鎖、同會員新付款在後 → 新付款照發自己的三代', () =>
  withDb(async (c) => {
    const { r1, r2, r3, x, trade, sub, alert } = await gatedPayment(c, 'NP20');
    await restoreEdge(c.sql, r1, r2);
    const other = connect();
    try {
      const pid = await pidOf(other);
      let paid: Promise<string> | undefined;
      await c.sql.begin(async (t) => {
        const tx = t as unknown as Sql;
        await rule(tx, alert, trade);
        paid = payInTx(other, x);
        await waitBlocked(tx, pid);
      });
      const trade2 = await paid!;
      const [s] = await c.sql`
        select id from public.subscriptions where payment_transaction_id = ${trade2}`;
      assertEquals(await rewards(c.sql, { sub: s.id }), [[1, r1], [2, r2], [3, r3]]);
      assertEquals(await rewards(c.sql, { sub }), []);
    } finally {
      await other.end();
    }
  }));

// ------------------------------------------------------------
// 7. 權限
// ------------------------------------------------------------

Deno.test('referral_reward_rulings：anon／authenticated 讀表與執行函式 → 權限錯誤', () =>
  withDb(async (c) => {
    const id = crypto.randomUUID();
    const calls = [
      `select * from public.referral_reward_rulings`,
      `select public.rule_reward_no_pay('${id}', 'x', 'x')`,
      `select public.revoke_reward_no_pay('${id}', 'x', 'x')`,
      `select * from public.reward_ruling_preview('${id}')`,
      `select public.referral_reward_ruled_no_pay('${id}', null)`,
    ];
    for (const role of ['anon', 'authenticated']) {
      for (const q of calls) {
        const e = await errorOf(c.sql.begin(async (tx) => {
          await tx.unsafe(`set local role ${role}`);
          await tx.unsafe(q);
        }));
        assertEquals(e?.code, '42501', `${role}: ${q}`);
      }
    }
    const [f] = await c.sql`
      select bool_and(p.prosecdef and p.proconfig::text like '%search_path=public%') as ok,
             bool_and(has_function_privilege('service_role', p.oid, 'execute')) as svc,
             count(*)::int as n
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
        ('rule_reward_no_pay', 'revoke_reward_no_pay', 'reward_ruling_preview',
         'referral_reward_ruled_no_pay')`;
    assertEquals([f.ok, f.svc, f.n], [true, true, 4]);
  }));

// ------------------------------------------------------------
// 8. 後台推薦樹：已裁不補不算缺漏（W11-18）
// ------------------------------------------------------------

/** 後台對某事件三代的判定。 */
async function auditResults(sql: Sql, user: string, ev: { sub?: string; claim?: string }) {
  const [r] = await sql`select public.admin_referral_payment_audit(${user}::uuid) as out`;
  const item = (r.out.items as {
    subscription_id: string | null;
    claim_id: string | null;
    generations: { result: string; reason: string | null }[];
  }[]).find((i) => (ev.sub ? i.subscription_id === ev.sub : i.claim_id === ev.claim))!;
  return item.generations.map((g) => g.reason ? `${g.result}:${g.reason}` : g.result);
}

async function missingCount(sql: Sql, user: string) {
  const [r] = await sql`
    select public.admin_referral_payment_anomalies(${user}::uuid, null) as out`;
  return r.out.missing_count as number;
}

const RULED = Array(3).fill('ruled_no_pay');
const MISSING = Array(3).fill('missing');

Deno.test('admin_referral_payment_audit：已裁不補 → 不算缺漏；同會員沒裁的缺漏照報；撤回後恢復', () =>
  withDb(async (c) => {
    const { r1, r2, x, trade, sub, alert } = await gatedPayment(c, 'NP21');
    const other = await pay(c, x); // 同樣被擋、沒有裁
    const { ruling_id } = await rule(c.sql, alert, trade);
    const undetermined = Array(3).fill('undeterminable:referrer_mismatch');
    assertEquals(await auditResults(c.sql, x, { sub }), RULED, '閘門仍擋著也顯示已裁');
    assertEquals(await auditResults(c.sql, x, { sub: other.sub }), undetermined);

    await restoreEdge(c.sql, r1, r2);
    assertEquals(await auditResults(c.sql, x, { sub }), RULED);
    assertEquals(await auditResults(c.sql, x, { sub: other.sub }), MISSING, '真缺漏不得被遮掉');
    assertEquals(await missingCount(c.sql, x), 3);

    await c.sql`select public.revoke_reward_no_pay(${ruling_id as string}::uuid, ${trade}, '改裁')`;
    assertEquals(await auditResults(c.sql, x, { sub }), MISSING);
    assertEquals(await missingCount(c.sql, x), 6);
  }));

Deno.test('admin_referral_payment_audit：任務續約已裁不補 → 不算缺漏', () =>
  withDb(async (c) => {
    const { r1, r2, x, claim, alert } = await gatedClaim(c, 'NP22');
    await rule(c.sql, alert, claim);
    await restoreEdge(c.sql, r1, r2);
    assertEquals(await auditResults(c.sql, x, { claim }), RULED);
    assertEquals(await missingCount(c.sql, x), 0);
  }));

Deno.test('admin_referral_payment_audit：已裁但該代已有獎金或本來沒有收獎人 → 照原判定', () =>
  withDb(async (c) => {
    const { r1, r2, r3, x, trade, sub, alert } = await gatedPayment(c, 'NP23');
    await rule(c.sql, alert, trade);
    await restoreEdge(c.sql, r1, r2);
    await dropEdge(c.sql, r2);
    await c.sql`update public.profiles set referred_by_user_id = null where id = ${r2}::uuid`;
    await c
      .sql`update public.profiles set referred_by_changed_at = null, referred_by_written_at = null
                where id = ${r2}::uuid`;
    await c.sql`
      insert into public.reward_transactions
        (user_id, type, amount, generation, referee_user_id, subscription_id, description)
      values (${r1}::uuid, 'referral_reward', 100, 1, ${x}::uuid, ${sub}::uuid, '測試：手動')`;
    assert(r3);
    assertEquals(await auditResults(c.sql, x, { sub }), ['paid', 'ruled_no_pay', 'not_applicable']);
  }));
