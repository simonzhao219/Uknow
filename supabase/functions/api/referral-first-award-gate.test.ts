// ============================================================
// 首次發獎閘門（第 9 波 S9；W9-15 P2-2、W9-16；業主 2026-12-06 Q1～Q4）
//
// 發獎唯一入口 apply_referral_side_effects 在 3c（三代）前判 referral_event_gate：
//   付款人、第 1、2 代任一人的推薦人在付款後才變動或實際寫入（付款人本人以付款時點寫入者豁免）、
//   或第 1、2 代會員資料推薦人與推薦邊不一致 → 三代不發、寫 error 告警交人工（Q1）；
//   推薦碼、預設推薦人、推薦邊、任務計數／推薦王照做（Q2）。
// 涵蓋即時付款、晚到開通（complete_paid_pending_order）與 repair（3a-bis 補綁後才判，W9-16）。
// ============================================================
import { assert, assertEquals } from 'jsr:@std/assert@1';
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

const GATED_PREFIX = '【獎金未發・請開 Claude 判定】';

async function snapshotDefaultCode(client: Client): Promise<string | null> {
  const { data } = await client.from('reward_config').select('default_referrer_code')
    .eq('id', true).single();
  return data?.default_referrer_code ?? null;
}

async function setDefaultCode(client: Client, code: string | null) {
  const { error } = await client.from('reward_config').update({ default_referrer_code: code })
    .eq('id', true);
  assertEquals(error, null, `設定 default_referrer_code 失敗: ${error?.message}`);
}

/** 與正式單號同長（20 碼英數），告警前 60 字的斷言才有意義。 */
function tradeNo20(): string {
  return `S9${crypto.randomUUID().replaceAll('-', '').slice(0, 18).toUpperCase()}`;
}

/** PayUni 的 PayTime（台北時間字串）；completed_at 取它。 */
function payTimeMinutesAgo(min: number): string {
  return new Date(Date.now() - min * 60_000 + 8 * 3600_000).toISOString()
    .slice(0, 19).replace('T', ' ');
}

/** 正式站註冊先於付款：把測試會員的推薦人時點校到兩小時前（直接改這兩欄不觸發觸發器）。 */
async function backdateReferrer(sql: Sql, id: string) {
  await sql`
    update public.profiles
    set referred_by_changed_at = now() - interval '2 hours',
        referred_by_written_at = now() - interval '2 hours'
    where id = ${id}::uuid`;
}

/**
 * 把推薦人時點釘在「台北今天 00:00」與現在的中點（W9-25）：晚於 AuthDay 錨點 00:00（舊碼必擋）、早於隨後的建單（修正後必放），
 * 測試結果不依賴 CI 執行的台北時段。上限 now()-2 分：同檔「有 PayTime」回應的付款時點是 1 分鐘前，推薦人須更早；
 * 代價是台北 00:00～00:04 之間執行時 AuthDay 案失牙（仍綠，不會誤紅）。
 */
async function pinReferrerAfterTaipeiMidnight(sql: Sql, ids: string[]) {
  await sql`
    with m as (select (date_trunc('day', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei') as t0)
    update public.profiles
    set referred_by_changed_at = least(m.t0 + (now() - m.t0) / 2, now() - interval '2 minutes'),
        referred_by_written_at = least(m.t0 + (now() - m.t0) / 2, now() - interval '2 minutes')
    from m
    where id = any(${ids}::uuid[])`;
}

/** 由上而下建一條已付款的推薦鏈（index 0 為最上游），推薦人時點校到付款之前。 */
async function paidChain(client: Client, sql: Sql, ids: string[], names: string[]) {
  const out: string[] = [];
  for (const name of names) {
    const up = out.at(-1);
    const u = await createTestUser(client, {
      name,
      ...(up ? { referredByCode: await getActiveReferralCode(client, up) } : {}),
    });
    ids.push(u.id);
    await backdateReferrer(sql, u.id);
    const { error } = await payForUser(client, u.id);
    assertEquals(error, null, `前置：${name} 付款`);
    out.push(u.id);
  }
  return out;
}

/** 付款後才換推薦人（profiles 與推薦邊一起改，changed_at／written_at＝now()）。 */
async function rewire(sql: Sql, id: string, to: string) {
  await sql.begin(async (tx) => {
    await tx`update public.profiles set referred_by_user_id = ${to}::uuid where id = ${id}::uuid`;
    await tx`update public.referral_edges set referrer_user_id = ${to}::uuid
             where referee_user_id = ${id}::uuid`;
  });
}

async function subscriptionOf(sql: Sql, trade: string): Promise<string> {
  const [r] = await sql`
    select id from public.subscriptions where payment_transaction_id = ${trade}`;
  if (!r) throw new Error(`subscriptionOf: ${trade} 沒有訂閱`);
  return r.id as string;
}

async function rewardsOf(sql: Sql, referee: string, sub: string) {
  const rows = await sql`
    select generation, user_id from public.reward_transactions
    where type = 'referral_reward' and referee_user_id = ${referee}::uuid
      and subscription_id = ${sub}::uuid
    order by generation`;
  return rows.map((r) => [r.generation as number, r.user_id as string]);
}

async function gatedAlerts(sql: Sql, referee: string) {
  return await sql`
    select severity, message, context from public.system_alerts
    where source = 'apply_referral_side_effects'
      and context->>'kind' = 'reward_gated'
      and context->>'referee' = ${referee}`;
}

async function hasActiveCode(sql: Sql, userId: string): Promise<boolean> {
  const [r] = await sql`
    select exists (select 1 from public.referral_codes
                   where user_id = ${userId}::uuid and status = 'active') as ok`;
  return r.ok as boolean;
}

/** 已付款（payuni_response 存 SUCCESS）但未開通的單＝notify 遺失的形狀。 */
async function seedPaidPending(sql: Sql, userId: string, trade: string, payTime: string) {
  await sql`
    insert into public.payment_orders (user_id, amount, status, payment_method, transaction_id, payuni_response)
    values (${userId}::uuid, 1200, 'pending', 'payuni', ${trade},
            ${sql.json({ Status: 'SUCCESS', MerTradeNo: trade, PayTime: payTime })})`;
}

// ------------------------------------------------------------
// 驗收 A：晚到開通
// ------------------------------------------------------------

Deno.test('complete_paid_pending_order：付款後第 1 代才換推薦人 → 三代不發、任務照計、告警一則', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, sql, ids, ['S9A 新第二代']);
    const [, r1] = await paidChain(client, sql, ids, ['S9A 原第二代', 'S9A 第一代']);
    const x = await createTestUser(client, {
      name: 'S9A 付款人',
      referredByCode: await getActiveReferralCode(client, r1),
    });
    ids.push(x.id);
    await backdateReferrer(sql, x.id);

    const trade = tradeNo20();
    await seedPaidPending(sql, x.id, trade, payTimeMinutesAgo(30));
    await rewire(sql, r1, newTop); // 付款之後、開通之前

    const [o] = await sql`
      select public.complete_paid_pending_order(id) as r
      from public.payment_orders where transaction_id = ${trade}`;
    assertEquals(o.r.outcome, 'completed', '開通照常');
    const sub = await subscriptionOf(sql, trade);

    assertEquals(await rewardsOf(sql, x.id, sub), [], '付款當下的鏈不可考 → 三代都不發（Q1）');
    assert(await hasActiveCode(sql, x.id), '推薦碼照建');
    const [pair] = await sql`
      select count(*)::int as n from public.referral_pair_history
      where referrer_user_id = ${r1}::uuid and referee_user_id = ${x.id}::uuid`;
    assertEquals(pair.n, 1, '任務計數照做（Q2）：第 1 代的配對紀錄照寫');

    const alerts = await gatedAlerts(sql, x.id);
    assertEquals(alerts.length, 1, '恰一則被擋告警');
    const [a] = alerts;
    assertEquals(a.severity, 'error');
    assert(
      (a.message as string).startsWith(`${GATED_PREFIX}單號 ${trade} 三代獎金未發`),
      `訊息開頭：${a.message}`,
    );
    assert((a.message as string).slice(0, 60).includes(trade), 'LINE 前 60 字含完整單號');
    assertEquals(a.context.reason, 'changed_after');
    assertEquals(a.context.subscription_id, sub);
    assertEquals(a.context.trade_no, trade);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 驗收 E：即時路徑同型窗口
// ------------------------------------------------------------

Deno.test('process_successful_payment：付款數分鐘後才處理且上游期間換線 → 三代不發、告警一則', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, sql, ids, ['S9E 新第二代']);
    const [, r1] = await paidChain(client, sql, ids, ['S9E 原第二代', 'S9E 第一代']);
    const x = await createTestUser(client, {
      name: 'S9E 付款人',
      referredByCode: await getActiveReferralCode(client, r1),
    });
    ids.push(x.id);
    await backdateReferrer(sql, x.id);

    const payTime = payTimeMinutesAgo(2); // PayUni 授權後 notify 延遲送達
    await rewire(sql, r1, newTop);
    const trade = tradeNo20();
    const paid = await payForUser(client, x.id, {
      tradeNo: trade,
      payuniResponse: { Status: 'SUCCESS', PayTime: payTime },
    });
    assertEquals(paid.error, null, '開通照常');
    const sub = await subscriptionOf(sql, trade);

    assertEquals(await rewardsOf(sql, x.id, sub), [], '與晚到開通同一閘門');
    assertEquals((await gatedAlerts(sql, x.id)).length, 1);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 驗收 B：正常即時付款不受影響
// ------------------------------------------------------------

Deno.test('process_successful_payment：推薦鏈在付款前就定 → 三代照發、無被擋告警', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [g3, g2, g1] = await paidChain(client, sql, ids, [
      'S9B 第三代',
      'S9B 第二代',
      'S9B 第一代',
    ]);
    const x = await createTestUser(client, {
      name: 'S9B 付款人',
      referredByCode: await getActiveReferralCode(client, g1),
    });
    ids.push(x.id);

    const trade = tradeNo20();
    const paid = await payForUser(client, x.id, { tradeNo: trade });
    assertEquals(paid.error, null);
    const sub = await subscriptionOf(sql, trade);

    assertEquals(await rewardsOf(sql, x.id, sub), [[1, g1], [2, g2], [3, g3]]);
    assertEquals((await gatedAlerts(sql, x.id)).length, 0);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

/** PayUni 的 AuthDay（台北日期 YYYYMMDD，今天）。 */
function authDayToday(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10).replaceAll('-', '');
}

/**
 * 三種 PayUni 回應：有 PayTime（付款時點取它）、無時點欄位（退回建單時點）、
 * 只有 AuthDay 沒有 AuthTime（payuni_paid_at 錨在台北當日 00:00，W9-24 P1-1）。
 */
const PAY_VARIANTS = [
  { label: '有 PayTime', resp: () => ({ Status: 'SUCCESS', PayTime: payTimeMinutesAgo(1) }) },
  { label: '無時點欄位', resp: () => ({ Status: 'SUCCESS' }) },
  { label: '只有 AuthDay', resp: () => ({ Status: 'SUCCESS', AuthDay: authDayToday() }) },
];

Deno.test('process_successful_payment：首購無推薦人、當場綁預設推薦人 → 本人豁免、三代照發', async () => {
  const client = adminClient();
  const original = await snapshotDefaultCode(client);
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [top, d] = await paidChain(client, sql, ids, ['S9B2 上游', 'S9B2 預設推薦人']);
    await pinReferrerAfterTaipeiMidnight(sql, [top, d]);
    await setDefaultCode(client, await getActiveReferralCode(client, d));
    for (const v of PAY_VARIANTS) {
      const x = await createTestUser(client, { name: `S9B2 首購 ${v.label}` });
      ids.push(x.id);
      const trade = tradeNo20();
      const paid = await payForUser(client, x.id, { tradeNo: trade, payuniResponse: v.resp() });
      assertEquals(paid.error, null, `${v.label}：付款`);
      const sub = await subscriptionOf(sql, trade);
      assertEquals(await rewardsOf(sql, x.id, sub), [[1, d], [2, top]], `${v.label}：三代照發`);
      assertEquals((await gatedAlerts(sql, x.id)).length, 0, `${v.label}：無被擋告警`);
    }
  } finally {
    await sql.end();
    await setDefaultCode(client, original);
    await deleteTestUsers(client, ids);
  }
});

Deno.test('process_successful_payment：續費者新約換到新推薦人 → 本人豁免、三代歸新推薦人', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [oldRef] = await paidChain(client, sql, ids, ['S9B3 原推薦人']);
    const [top, newRef] = await paidChain(client, sql, ids, ['S9B3 新上游', 'S9B3 新推薦人']);
    await pinReferrerAfterTaipeiMidnight(sql, [top, newRef]);
    const newCode = await getActiveReferralCode(client, newRef);
    for (const v of PAY_VARIANTS) {
      const m = await createTestUser(client, {
        name: `S9B3 會員 ${v.label}`,
        referredByCode: await getActiveReferralCode(client, oldRef),
      });
      ids.push(m.id);
      await pinReferrerAfterTaipeiMidnight(sql, [m.id]);
      assertEquals((await payForUser(client, m.id)).error, null, `${v.label}：前置首購`);
      const past = new Date(Date.now() - 10 * 86400_000).toISOString();
      await sql`update public.subscriptions set end_date = ${past}::timestamptz,
                grace_period_end = ${past}::timestamptz where user_id = ${m.id}::uuid`;

      const trade = tradeNo20();
      const [p] = await sql`
        select public.prepare_payment_order(
          p_user_id => ${m.id}::uuid, p_trade_no => ${trade}, p_renewal_mode => 'fresh',
          p_referrer_user_id => ${newRef}::uuid, p_referrer_code => ${newCode},
          p_referrer_source => 'code') as r`;
      assertEquals(p.r.outcome, 'ok', `${v.label}：建新約單`);
      await sql`select public.process_successful_payment(${m.id}::uuid, ${trade}, ${trade},
                ${sql.json(v.resp())})`;

      const sub = await subscriptionOf(sql, trade);
      assertEquals(
        await rewardsOf(sql, m.id, sub),
        [[1, newRef], [2, top]],
        `${v.label}：歸新推薦人`,
      );
      assertEquals((await gatedAlerts(sql, m.id)).length, 0, `${v.label}：無被擋告警`);
    }
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('process_successful_payment：只有 AuthDay 沒有 AuthTime、當天註冊當天付款 → 三代照發', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [g2, g1] = await paidChain(client, sql, ids, ['S9I 第二代', 'S9I 第一代']);
    await pinReferrerAfterTaipeiMidnight(sql, [g2, g1]);
    // 剛註冊（推薦人寫入＝現在），不校時點：正式站「當天註冊、當天付款」的形狀。
    const x = await createTestUser(client, {
      name: 'S9I 付款人',
      referredByCode: await getActiveReferralCode(client, g1),
    });
    ids.push(x.id);
    const trade = tradeNo20();
    const paid = await payForUser(client, x.id, {
      tradeNo: trade,
      payuniResponse: { Status: 'SUCCESS', AuthDay: authDayToday() },
    });
    assertEquals(paid.error, null);
    const sub = await subscriptionOf(sql, trade);

    assertEquals(await rewardsOf(sql, x.id, sub), [[1, g1], [2, g2]], '事件時點不得錨在當日 00:00');
    assertEquals((await gatedAlerts(sql, x.id)).length, 0);
    const [po] = await sql`
      select completed_at >= created_at as after_order,
             (completed_at at time zone 'Asia/Taipei')::date = (now() at time zone 'Asia/Taipei')::date as same_day
      from public.payment_orders where transaction_id = ${trade}`;
    assertEquals(
      [po.after_order, po.same_day],
      [true, true],
      '付款時點＝不早於建單、仍在 AuthDay 當天',
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 驗收 C：W9-16——repair 經 3a-bis 補綁預設推薦人後才判閘門
// ------------------------------------------------------------

Deno.test('repair_orphaned_payments：補綁的預設推薦人在付款後換過上游 → 三代不發、告警一則', async () => {
  const client = adminClient();
  const original = await snapshotDefaultCode(client);
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, sql, ids, ['S9C 新上游']);
    const [, d] = await paidChain(client, sql, ids, ['S9C 原上游', 'S9C 預設推薦人']);
    const x = await createTestUser(client, { name: 'S9C 付款人' });
    ids.push(x.id);

    await setDefaultCode(client, null); // 首購當下預設推薦人停用 → 不綁
    const trade = tradeNo20();
    const paid = await payForUser(client, x.id, {
      tradeNo: trade,
      payuniResponse: { Status: 'SUCCESS', PayTime: payTimeMinutesAgo(30) },
    });
    assertEquals(paid.error, null, '前置：首購');
    const sub = await subscriptionOf(sql, trade);
    // 造「周邊寫入整段失敗」：沒推薦碼 → 經缺碼分支成為 repair 候選。
    await sql`delete from public.referral_codes where user_id = ${x.id}::uuid`;
    await rewire(sql, d, newTop); // D 的上游在 x 付款之後換線
    await setDefaultCode(client, await getActiveReferralCode(client, d));

    const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x.id });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);

    const [p] = await sql`
      select pr.referred_by_user_id as ref, e.referrer_user_id as edge
      from public.profiles pr left join public.referral_edges e on e.referee_user_id = pr.id
      where pr.id = ${x.id}::uuid`;
    assertEquals([p.ref, p.edge], [d, d], '前置：3a-bis 補綁 D、推薦邊照寫');
    assert(await hasActiveCode(sql, x.id), '推薦碼照補');
    assertEquals(await rewardsOf(sql, x.id, sub), [], 'D 的上游在付款後換線 → 三代都不發');
    const alerts = await gatedAlerts(sql, x.id);
    assertEquals(alerts.length, 1);
    assertEquals(alerts[0].context.reason, 'changed_after');
  } finally {
    await sql.end();
    await setDefaultCode(client, original);
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 驗收 D：去重與已發過不告警
// ------------------------------------------------------------

Deno.test('apply_referral_side_effects：同一被擋事件重跑 → 告警仍只有一則', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, sql, ids, ['S9D 新第二代']);
    const [, r1] = await paidChain(client, sql, ids, ['S9D 原第二代', 'S9D 第一代']);
    const x = await createTestUser(client, {
      name: 'S9D 付款人',
      referredByCode: await getActiveReferralCode(client, r1),
    });
    ids.push(x.id);
    await backdateReferrer(sql, x.id);

    const payTime = payTimeMinutesAgo(30);
    await rewire(sql, r1, newTop);
    const trade = tradeNo20();
    assertEquals(
      (await payForUser(client, x.id, {
        tradeNo: trade,
        payuniResponse: { Status: 'SUCCESS', PayTime: payTime },
      })).error,
      null,
    );
    const sub = await subscriptionOf(sql, trade);
    const [po] = await sql`
      select completed_at from public.payment_orders where transaction_id = ${trade}`;

    await sql`select public.apply_referral_side_effects(${x.id}::uuid, ${sub}::uuid,
              ${po.completed_at}::timestamptz)`;
    assertEquals(await rewardsOf(sql, x.id, sub), []);
    assertEquals((await gatedAlerts(sql, x.id)).length, 1, '同事件未處理的告警已存在就不重寫');
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('apply_referral_side_effects：獎金已發過的事件事後上游換線再重跑 → 不寫被擋告警', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, sql, ids, ['S9F 新第二代']);
    const [oldTop, r1] = await paidChain(client, sql, ids, ['S9F 原第二代', 'S9F 第一代']);
    const x = await createTestUser(client, {
      name: 'S9F 付款人',
      referredByCode: await getActiveReferralCode(client, r1),
    });
    ids.push(x.id);
    const trade = tradeNo20();
    assertEquals((await payForUser(client, x.id, { tradeNo: trade })).error, null);
    const sub = await subscriptionOf(sql, trade);
    assertEquals(await rewardsOf(sql, x.id, sub), [[1, r1], [2, oldTop]], '前置：當時照發');

    await rewire(sql, r1, newTop);
    const [po] = await sql`
      select completed_at from public.payment_orders where transaction_id = ${trade}`;
    await sql`select public.apply_referral_side_effects(${x.id}::uuid, ${sub}::uuid,
              ${po.completed_at}::timestamptz)`;

    assertEquals(await rewardsOf(sql, x.id, sub), [[1, r1], [2, oldTop]], '已發的不動');
    assertEquals((await gatedAlerts(sql, x.id)).length, 0, '已發過的事件不是待判定');
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 閘門出錯 → fail-closed（審查 r1 #1）
// ------------------------------------------------------------

Deno.test('apply_referral_side_effects：閘門本身擲錯 → 視同被擋、推薦碼與推薦邊仍保留', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [r1] = await paidChain(client, sql, ids, ['S9G 第一代']);
    const x = await createTestUser(client, {
      name: 'S9G 付款人',
      referredByCode: await getActiveReferralCode(client, r1),
    });
    ids.push(x.id);
    const trade = tradeNo20();
    const rollback = new Error('S9G rollback');

    // 故障注入只在這個交易內：DDL 隨交易回滾，其他測試看不到。
    await sql.begin(async (tx) => {
      await tx`
        create or replace function public.referral_event_gate(
          p_user uuid, p_at timestamptz, p_recipients uuid[])
        returns text language plpgsql as $$
        begin raise exception 'S9G 閘門故障注入'; end $$`;
      await tx`
        insert into public.payment_orders (user_id, amount, status, payment_method, transaction_id)
        values (${x.id}::uuid, 1200, 'pending', 'payuni', ${trade})`;
      await tx`select public.process_successful_payment(${x.id}::uuid, ${trade}, ${trade},
                ${tx.json({ Status: 'SUCCESS' })})`;

      const [s] = await tx`
        select id from public.subscriptions where payment_transaction_id = ${trade}`;
      assert(s, '開通照常');
      const [r] = await tx`
        select count(*)::int as n from public.reward_transactions
        where type = 'referral_reward' and subscription_id = ${s.id}::uuid`;
      assertEquals(r.n, 0, 'fail-closed：不發');
      const [c] = await tx`
        select exists (select 1 from public.referral_codes where user_id = ${x.id}::uuid
                       and status = 'active') as code,
               (select referrer_user_id from public.referral_edges
                where referee_user_id = ${x.id}::uuid) as edge`;
      assertEquals([c.code, c.edge], [true, r1], '閘門出錯不回滾推薦碼與推薦邊');
      const [a] = await tx`
        select context->>'reason' as reason from public.system_alerts
        where source = 'apply_referral_side_effects' and context->>'kind' = 'reward_gated'
          and context->>'referee' = ${x.id}`;
      assertEquals(a?.reason, 'gate_error');
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 驗收 H：被閘門擋在 repair 候選外且缺推薦碼 → error 告警（Q4，W9-13 Q3 維持一起擋）
// ------------------------------------------------------------

async function codeMissingAlerts(sql: Sql, referee: string) {
  return await sql`
    select severity, message, context, resolved_at from public.system_alerts
    where source = 'repair_orphaned_payments'
      and context->>'kind' = 'referral_code_missing'
      and context->>'referee' = ${referee}`;
}

Deno.test('repair_orphaned_payments：缺推薦碼且被閘門擋下 → 碼不補、告警一則、標處理後也不重推', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, sql, ids, ['S9H 新第二代']);
    const [, r1, x] = await paidChain(client, sql, ids, [
      'S9H 原第二代',
      'S9H 第一代',
      'S9H 付款人',
    ]);
    const [po] = await sql`
      select transaction_id from public.payment_orders
      where user_id = ${x}::uuid and status = 'completed'`;
    await sql`delete from public.referral_codes where user_id = ${x}::uuid`;
    await rewire(sql, r1, newTop); // 付款後上游換線 → repair 候選閘門整筆擋下

    const repair = async () => {
      const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x });
      assertEquals(error, null, `自癒失敗: ${error?.message}`);
    };
    await repair();
    assertEquals(await hasActiveCode(sql, x), false, '維持 W9-13 Q3：推薦碼一併不補');
    const alerts = await codeMissingAlerts(sql, x);
    assertEquals(alerts.length, 1, '跑完仍缺碼 → 一則');
    assertEquals(alerts[0].severity, 'error');
    assert(
      (alerts[0].message as string).startsWith(
        `【推薦碼未建立・請開 Claude 補建】單號 ${po.transaction_id} 會員已付款但沒有推薦碼`,
      ),
      `訊息開頭：${alerts[0].message}`,
    );
    assertEquals(alerts[0].context.trade_no, po.transaction_id);

    await repair();
    assertEquals((await codeMissingAlerts(sql, x)).length, 1, '未處理時重跑不重寫');
    await sql`update public.system_alerts set resolved_at = now()
              where source = 'repair_orphaned_payments' and context->>'referee' = ${x}`;
    await repair();
    assertEquals(
      (await codeMissingAlerts(sql, x)).length,
      1,
      '業主裁不補標處理後，載入個人頁不再重推',
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('repair_orphaned_payments：有推薦碼的會員 → 不寫缺碼告警', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, x] = await paidChain(client, sql, ids, ['S9H2 推薦人', 'S9H2 付款人']);
    const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x });
    assertEquals(error, null);
    assertEquals((await codeMissingAlerts(sql, x)).length, 0);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('repair_orphaned_payments：已完成付款卻沒有訂閱也沒有推薦碼 → 缺碼告警只寫一次', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const x = await createTestUser(client, { name: 'S9H3 無訂閱付款人' });
    ids.push(x.id);
    // 舊資料／人工刪過訂閱的形狀：completed 單沒有對應訂閱（後台 no_subscription 原因）。
    await sql`
      insert into public.payment_orders
        (user_id, amount, status, payment_method, transaction_id, completed_at)
      values (${x.id}::uuid, 1200, 'completed', 'payuni', ${tradeNo20()}, now())`;
    for (let i = 0; i < 2; i++) {
      const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x.id });
      assertEquals(error, null, `自癒失敗: ${error?.message}`);
    }
    assertEquals((await codeMissingAlerts(sql, x.id)).length, 1, '沒有訂閱時去重不得失效');
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});
