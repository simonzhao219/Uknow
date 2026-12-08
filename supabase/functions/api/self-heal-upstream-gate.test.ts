// ============================================================
// §8.3 自癒閘門與 §13.2 查帳閘門同一規則（第 9 波 S4，W9-10／W9-13）。
//
// 由調查探針（#556）帶入：
//   U4（W8-19）：set_config('uknow.referred_by_changed_at', …, true) 活到交易結束。
//     有設時點的寫入點各記自己的時點；沒設時點的寫入若排在後面會沿用（機制存在、
//     現行無此路徑；防線列第 10 波候選，W9-13）——這兩案釘現行行為。
//   W8-16：自癒閘門看付款人＋第 1、2 代的 changed_at／written_at（referral_heal_gate_ok）。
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

async function subscriptionOf(client: Client, tradeNo: string): Promise<string> {
  const { data } = await client.from('subscriptions').select('id')
    .eq('payment_transaction_id', tradeNo).single();
  if (!data) throw new Error(`subscriptionOf: ${tradeNo} 沒有訂閱`);
  return data.id;
}

/** PayUni 的 PayTime（台北時間字串）；completed_at 取它。 */
function payTimeMinutesAgo(min: number): string {
  return new Date(Date.now() - min * 60_000 + 8 * 3600_000).toISOString()
    .slice(0, 19).replace('T', ' ');
}

async function recipientOf(client: Client, referee: string, sub: string, gen: number) {
  const { data } = await client.from('reward_transactions').select('user_id')
    .eq('referee_user_id', referee).eq('subscription_id', sub).eq('generation', gen)
    .eq('type', 'referral_reward');
  return (data ?? []).map((r) => r.user_id as string);
}

async function deleteReward(client: Client, referee: string, sub: string, gen: number) {
  const { error } = await client.from('reward_transactions').delete()
    .eq('referee_user_id', referee).eq('subscription_id', sub).eq('generation', gen)
    .eq('type', 'referral_reward');
  assertEquals(error, null, `刪獎金列失敗（造「當初發獎失敗」）: ${error?.message}`);
}

// ------------------------------------------------------------
// U4：同一交易內的交易層付款時點
// ------------------------------------------------------------

/**
 * 兩位無推薦人的會員各完成一次首購（預設推薦人停用中，所以都沒綁），
 * 再開預設推薦人，回傳兩人的首購訂閱。
 */
async function twoUnboundFirstBuyers(client: Client, ids: string[]) {
  const referrer = await createTestUser(client, { name: 'U4 預設推薦人' });
  const x = await createTestUser(client, { name: 'U4 會員X' });
  const y = await createTestUser(client, { name: 'U4 會員Y' });
  const z = await createTestUser(client, { name: 'U4 會員Z' });
  ids.push(referrer.id, x.id, y.id, z.id);
  await payForUser(client, referrer.id);
  await setDefaultCode(client, null);
  const px = await payForUser(client, x.id);
  const py = await payForUser(client, y.id);
  assertEquals([px.error, py.error], [null, null], '前置：首購付款');
  await setDefaultCode(client, await getActiveReferralCode(client, referrer.id));
  return {
    referrer: referrer.id,
    x: x.id,
    y: y.id,
    z: z.id,
    subX: await subscriptionOf(client, px.tradeNo),
    subY: await subscriptionOf(client, py.tradeNo),
  };
}

Deno.test('U4：同一交易接連補綁兩位會員的預設推薦人 → 各記自己的付款時點', async () => {
  const client = adminClient();
  const original = await snapshotDefaultCode(client);
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const f = await twoUnboundFirstBuyers(client, ids);
    const tA = '2026-01-02T03:00:00.000Z';
    const tB = '2026-01-02T05:00:00.000Z';

    await sql.begin(async (tx) => {
      await tx`select public.apply_referral_side_effects(${f.x}::uuid, ${f.subX}::uuid, ${tA}::timestamptz)`;
      await tx`select public.apply_referral_side_effects(${f.y}::uuid, ${f.subY}::uuid, ${tB}::timestamptz)`;
    });

    const rows = await sql`
      select id, referred_by_user_id as ref,
             referred_by_changed_at = case id when ${f.x}::uuid then ${tA}::timestamptz
                                              else ${tB}::timestamptz end as own_time
      from public.profiles where id in (${f.x}::uuid, ${f.y}::uuid) order by id`;
    for (const r of rows) {
      assertEquals(r.ref, f.referrer, '前置：3a-bis 綁到預設推薦人');
      assert(r.own_time, `會員 ${r.id} 的 changed_at 應是自己那張單的付款時點`);
    }
  } finally {
    await sql.end();
    await setDefaultCode(client, original);
    await deleteTestUsers(client, ids);
  }
});

Deno.test('U4 機制：同交易後續不設時點的推薦人寫入 → 沿用前一筆付款時點', async () => {
  const client = adminClient();
  const original = await snapshotDefaultCode(client);
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const f = await twoUnboundFirstBuyers(client, ids);
    const tA = '2026-01-02T03:00:00.000Z';

    // 現行沒有任何寫入點這樣排（見 PR 內文的寫入點盤點）；這裡直接造出來，
    // 釘住「GUC 活到交易結束」——日後新增不設時點的寫入點、又與付款同交易時就會踩到。
    await sql.begin(async (tx) => {
      await tx`select public.apply_referral_side_effects(${f.x}::uuid, ${f.subX}::uuid, ${tA}::timestamptz)`;
      await tx`update public.profiles set referred_by_user_id = ${f.referrer}::uuid where id = ${f.z}::uuid`;
    });

    const [r] = await sql`
      select referred_by_changed_at = ${tA}::timestamptz as leaked,
             referred_by_written_at > ${tA}::timestamptz as written_now
      from public.profiles where id = ${f.z}::uuid`;
    assert(r.leaked, 'Z 的 changed_at 沿用了 X 的付款時點');
    assert(r.written_now, 'written_at 不讀 GUC，仍是寫入交易的 now()');
  } finally {
    await sql.end();
    await setDefaultCode(client, original);
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 階段 2：repair_orphaned_payments 套 referral_heal_gate_ok（整筆三代都不補，W9-13）
// ------------------------------------------------------------

Deno.test('repair_orphaned_payments：付款人晚寫入且未豁免 → 缺的第 1 代不補', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const oldRef = await createTestUser(client, { name: 'W816 原推薦人' });
    const newRef = await createTestUser(client, { name: 'W816 新推薦人' });
    ids.push(oldRef.id, newRef.id);
    await payForUser(client, oldRef.id);
    await payForUser(client, newRef.id);
    const x = await createTestUser(client, {
      name: 'W816 付款人',
      referredByCode: await getActiveReferralCode(client, oldRef.id),
    });
    ids.push(x.id);
    // 第 9 波 S9：首次發獎也過閘門——付款人的註冊（寫推薦人）要早於回溯的付款時點，
    // 與正式站「註冊先於付款」同形狀，否則首次發獎就被擋、前置不成立。
    await sql`update public.profiles
              set referred_by_changed_at = now() - interval '2 hours',
                  referred_by_written_at = now() - interval '2 hours'
              where id = ${x.id}::uuid`;

    // T2＝30 分鐘前完成的付款；當時推薦人是原推薦人。造「當初第 1 代發獎失敗」。
    const paid = await payForUser(client, x.id, {
      payuniResponse: { Status: 'SUCCESS', PayTime: payTimeMinutesAgo(30) },
    });
    assertEquals(paid.error, null, '前置：付款');
    const sub = await subscriptionOf(client, paid.tradeNo);
    assertEquals(await recipientOf(client, x.id, sub, 1), [oldRef.id], '前置：當時歸原推薦人');
    await deleteReward(client, x.id, sub, 1);

    // 造晚到開通：另一張 T1（60 分鐘前）付款的新約換線，現在（T3）才由 heal 寫入。
    const t1 = new Date(Date.now() - 60 * 60_000).toISOString();
    await sql.begin(async (tx) => {
      await tx`select set_config('uknow.referred_by_changed_at', ${t1}, true)`;
      await tx`update public.profiles set referred_by_user_id = ${newRef.id}::uuid where id = ${x.id}::uuid`;
      await tx`update public.referral_edges set referrer_user_id = ${newRef.id}::uuid
               where referee_user_id = ${x.id}::uuid`;
    });
    const [zone] = await sql`
      select pr.referred_by_changed_at <= po.completed_at as gate_changed,
             pr.referred_by_written_at <= po.completed_at as gate_written
      from public.profiles pr join public.payment_orders po on po.user_id = pr.id
      where pr.id = ${x.id}::uuid and po.transaction_id = ${paid.tradeNo}`;
    assertEquals(
      [zone.gate_changed, zone.gate_written],
      [true, false],
      '前置：落在兩種閘門的差異區',
    );

    const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x.id });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);
    assertEquals(
      await recipientOf(client, x.id, sub, 1),
      [],
      '實際寫入晚於這筆付款、changed_at 也不是這筆的付款時點 → 無法判定，交人工',
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('repair_orphaned_payments：第 1 代在付款後才換線 → 整筆三代都不補', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const oldTop = await createTestUser(client, { name: 'W816 原第二代' });
    const newTop = await createTestUser(client, { name: 'W816 新第二代' });
    ids.push(oldTop.id, newTop.id);
    await payForUser(client, oldTop.id);
    await payForUser(client, newTop.id);
    const r1 = await createTestUser(client, {
      name: 'W816 第一代',
      referredByCode: await getActiveReferralCode(client, oldTop.id),
    });
    ids.push(r1.id);
    await payForUser(client, r1.id);
    const x = await createTestUser(client, {
      name: 'W816 上游付款人',
      referredByCode: await getActiveReferralCode(client, r1.id),
    });
    ids.push(x.id);

    const paid = await payForUser(client, x.id);
    assertEquals(paid.error, null, '前置：付款');
    const sub = await subscriptionOf(client, paid.tradeNo);
    assertEquals(await recipientOf(client, x.id, sub, 2), [oldTop.id], '前置：當時第 2 代歸原上游');
    await deleteReward(client, x.id, sub, 1);
    await deleteReward(client, x.id, sub, 2);

    // 付款之後第一代才換推薦人（changed_at 與 written_at 都晚於付款）。
    await sql.begin(async (tx) => {
      await tx`update public.profiles set referred_by_user_id = ${newTop.id}::uuid where id = ${r1.id}::uuid`;
      await tx`update public.referral_edges set referrer_user_id = ${newTop.id}::uuid
               where referee_user_id = ${r1.id}::uuid`;
    });

    const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x.id });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);
    assertEquals(
      [await recipientOf(client, x.id, sub, 1), await recipientOf(client, x.id, sub, 2)],
      [[], []],
      '上游事後換線 → 無法判定；第 1 代雖不受影響也一併不補（整筆，W9-13）',
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

/** 由上而下建一條已付款的推薦鏈，回傳 id（index 0 為最上游）。 */
async function paidChain(client: Client, ids: string[], names: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const name of names) {
    const up = out.at(-1);
    const u = await createTestUser(client, {
      name,
      ...(up ? { referredByCode: await getActiveReferralCode(client, up) } : {}),
    });
    ids.push(u.id);
    const { error } = await payForUser(client, u.id);
    assertEquals(error, null, `前置：${name} 付款`);
    out.push(u.id);
  }
  return out;
}

async function rewire(sql: postgres.Sql, id: string, to: string, edgeOnly = false) {
  await sql.begin(async (tx) => {
    if (!edgeOnly) {
      await tx`update public.profiles set referred_by_user_id = ${to}::uuid where id = ${id}::uuid`;
    }
    await tx`update public.referral_edges set referrer_user_id = ${to}::uuid
             where referee_user_id = ${id}::uuid`;
  });
}

async function latestSub(client: Client, userId: string): Promise<string> {
  const { data } = await client.from('subscriptions').select('id').eq('user_id', userId)
    .order('created_at', { ascending: false }).limit(1).single();
  if (!data) throw new Error(`latestSub: ${userId} 沒有訂閱`);
  return data.id;
}

Deno.test('repair_orphaned_payments：第 2 代在付款後才換線 → 缺的第 3 代不補', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, ids, ['W816 新第三代']);
    const [oldTop, r2, , x] = await paidChain(client, ids, [
      'W816 原第三代',
      'W816 第二代',
      'W816 第一代 B',
      'W816 付款人 B',
    ]);
    const sub = await latestSub(client, x);
    assertEquals(await recipientOf(client, x, sub, 3), [oldTop], '前置：當時第 3 代歸原上游');
    await deleteReward(client, x, sub, 3);
    await rewire(sql, r2, newTop);

    const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);
    assertEquals(await recipientOf(client, x, sub, 3), []);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('repair_orphaned_payments：第 1 代的推薦邊與會員資料不一致 → 缺的第 2 代不補', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [other] = await paidChain(client, ids, ['W816 邊外的人']);
    const [top, r1, x] = await paidChain(client, ids, [
      'W816 第二代 C',
      'W816 第一代 C',
      'W816 付款人 C',
    ]);
    const sub = await latestSub(client, x);
    assertEquals(await recipientOf(client, x, sub, 2), [top], '前置：當時第 2 代');
    await deleteReward(client, x, sub, 2);
    await rewire(sql, r1, other, true); // 只改推薦邊（無時間戳的改線）

    const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);
    assertEquals(await recipientOf(client, x, sub, 2), []);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('repair_orphaned_payments：缺推薦碼＋上游事後換線 → 推薦碼也一併不補（W9-13）', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, ids, ['W816 新第二代 D']);
    const [, r1, x] = await paidChain(client, ids, [
      'W816 原第二代 D',
      'W816 第一代 D',
      'W816 付款人 D',
    ]);
    await sql`delete from public.referral_codes where user_id = ${x}::uuid`;
    await rewire(sql, r1, newTop);

    const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);
    const [r] = await sql`
      select count(*)::int as n from public.referral_codes
      where user_id = ${x}::uuid and status = 'active'`;
    assertEquals(r.n, 0, '閘門擋在候選查詢頂層，缺碼分支一起擋；改走手冊〈補建推薦碼〉');
    const [a] = await sql`
      select count(*)::int as n from public.system_alerts
      where source = 'repair_orphaned_payments' and context->>'kind' = 'referral_code_missing'
        and context->>'referee' = ${x} and severity = 'error'`;
    assertEquals(
      a.n,
      1,
      '第 9 波 S9（Q4）：跑完仍缺碼 → error 告警推 LINE，不再只靠付款當下的 warning',
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('process_successful_payment：晚到的新約單在另一筆已開通後才處理 → 判重複付款、不換線', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [oldRef] = await paidChain(client, ids, ['0c 原推薦人']);
    const [newRef] = await paidChain(client, ids, ['0c 新推薦人']);
    const m = await createTestUser(client, {
      name: '0c 會員',
      referredByCode: await getActiveReferralCode(client, oldRef),
    });
    ids.push(m.id);
    assertEquals((await payForUser(client, m.id)).error, null, '前置：首購');
    const past = new Date(Date.now() - 10 * 86400_000).toISOString();
    await sql`update public.subscriptions set end_date = ${past}::timestamptz,
              grace_period_end = ${past}::timestamptz where user_id = ${m.id}::uuid`;

    // T1：新約換到新推薦人的單，notify 遺失（仍 pending）。
    const t1 = `0C-FRESH-${crypto.randomUUID().slice(0, 8)}`;
    const [p] = await sql`
      select public.prepare_payment_order(
        p_user_id => ${m.id}::uuid, p_trade_no => ${t1}, p_renewal_mode => 'fresh',
        p_referrer_user_id => ${newRef}::uuid,
        p_referrer_code => ${await getActiveReferralCode(client, newRef)},
        p_referrer_source => 'code') as r`;
    assertEquals(p.r.outcome, 'ok', '前置：建新約單');
    // T2：另一張續約單先開通。
    const t2 = `0C-EXT-${crypto.randomUUID().slice(0, 8)}`;
    await sql`insert into public.payment_orders (user_id, amount, status, payment_method, transaction_id, renewal_mode)
              values (${m.id}::uuid, 1200, 'pending', 'payuni', ${t2}, 'extend')`;
    await sql`select public.process_successful_payment(${m.id}::uuid, ${t2}, ${t2},
              ${sql.json({ Status: 'SUCCESS', PayTime: payTimeMinutesAgo(30) })})`;
    // T3：晚到的 T1 單才處理（付款時點 60 分鐘前）。
    await sql`select public.process_successful_payment(${m.id}::uuid, ${t1}, ${t1},
              ${sql.json({ Status: 'SUCCESS', PayTime: payTimeMinutesAgo(60) })})`;

    const [r] =
      await sql`select referred_by_user_id as ref from public.profiles where id = ${m.id}::uuid`;
    assertEquals(
      r.ref,
      oldRef,
      '0c 判重複付款 → 0d 不換線；窗口內的付款到不了晚到換線（#556 調查修正）',
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('repair_orphaned_payments：同一次呼叫內 T1 先補綁預設推薦人 → 較晚的 T2 整筆不補（W9-14）', async () => {
  const client = adminClient();
  const original = await snapshotDefaultCode(client);
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [d] = await paidChain(client, ids, ['W915 預設推薦人']);
    const x = await createTestUser(client, { name: 'W915 付款人' });
    ids.push(x.id);
    await setDefaultCode(client, null); // 首購當下預設推薦人停用 → 不綁
    const p1 = await payForUser(client, x.id, {
      payuniResponse: { Status: 'SUCCESS', PayTime: payTimeMinutesAgo(60) },
    });
    const p2 = await payForUser(client, x.id, {
      payuniResponse: { Status: 'SUCCESS', PayTime: payTimeMinutesAgo(30) },
    });
    assertEquals([p1.error, p2.error], [null, null], '前置：T1、T2 付款');
    const [sub1, sub2] = [
      await subscriptionOf(client, p1.tradeNo),
      await subscriptionOf(client, p2.tradeNo),
    ];
    // 造「周邊寫入整段失敗」：沒推薦人也沒推薦碼 → 兩筆都經缺碼分支成為候選。
    await sql`delete from public.referral_codes where user_id = ${x.id}::uuid`;
    await setDefaultCode(client, await getActiveReferralCode(client, d));

    const { error } = await client.rpc('repair_orphaned_payments', { p_user_id: x.id });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);
    assertEquals(
      [await recipientOf(client, x.id, sub1, 1), await recipientOf(client, x.id, sub2, 1)],
      [[d], []],
      'T1 本人豁免照補；T2 在補綁之後重判閘門 → 實際寫入晚於 T2、changed_at≠T2 → 不補',
    );
  } finally {
    await sql.end();
    await setDefaultCode(client, original);
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 階段 3：repair_orphaned_claim_rewards 套同一閘門（事件時點＝claimed_at）
// ------------------------------------------------------------

/** 以 DB 的 now() 記一筆已領取、尚未發獎的推薦王 credit，回傳 claim id。 */
async function seedClaim(
  client: Client,
  sql: postgres.Sql,
  x: string,
  month: string,
): Promise<string> {
  const [r] = await sql`
    insert into public.referral_king_rewards (user_id, month_key, status, claimed_at, resulting_subscription_id)
    values (${x}::uuid, ${month}, 'claimed', now(), ${await latestSub(client, x)}::uuid)
    returning id`;
  return r.id as string;
}

async function claimRewards(sql: postgres.Sql, claim: string): Promise<number> {
  const [r] = await sql`
    select count(*)::int as n from public.reward_transactions
    where source_claim_id = ${claim}::uuid and type = 'referral_reward'`;
  return r.n as number;
}

Deno.test('repair_orphaned_claim_rewards：第 1 代在領取後才換線 → 整筆不補', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [newTop] = await paidChain(client, ids, ['領取 新第二代']);
    const [, r1, x] = await paidChain(client, ids, ['領取 原第二代', '領取 第一代', '領取 付款人']);
    const claim = await seedClaim(client, sql, x, '2025-01');
    await rewire(sql, r1, newTop); // 交易晚於領取 → changed_at、written_at 都晚於 claimed_at

    const { error } = await client.rpc('repair_orphaned_claim_rewards', { p_user_id: x });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);
    assertEquals(await claimRewards(sql, claim), 0);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('repair_orphaned_claim_rewards：付款人推薦人實際寫入晚於領取 → 不補', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, x] = await paidChain(client, ids, ['領取 推薦人 E', '領取 付款人 E']);
    const claim = await seedClaim(client, sql, x, '2025-02');
    // 推薦人未變，觸發器不動；直接把實際寫入時點推到領取之後（changed_at 維持較早）。
    await sql`update public.profiles set referred_by_written_at = now() + interval '1 hour'
              where id = ${x}::uuid`;

    const { error } = await client.rpc('repair_orphaned_claim_rewards', { p_user_id: x });
    assertEquals(error, null, `自癒失敗: ${error?.message}`);
    assertEquals(await claimRewards(sql, claim), 0);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 階段 1：共用規則 referral_event_gate（後台與自癒同一份；W9-13）
// ------------------------------------------------------------

/** 直連建 auth.users（handle_new_user 會長出 profiles），不經 Edge。 */
async function insertAuthUser(sql: postgres.Sql | postgres.TransactionSql): Promise<string> {
  const [row] = await sql`
    insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data,
                            raw_app_meta_data, created_at, updated_at)
    values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated',
            'authenticated', 'gate-' || gen_random_uuid() || '@example.invalid',
            '{}', '{}', now(), now())
    returning id`;
  return row.id as string;
}

const T0 = '2026-01-01T00:00:00.000Z'; // 鏈建立的時點（早於事件）
const T = '2026-02-01T00:00:00.000Z'; // 事件時點
const LATE = '2026-03-01T00:00:00.000Z'; // 晚於事件

/** 推薦人（換線時觸發器寫 now()）→ 再把兩個時點改成指定值（推薦人未變，觸發器不動）。 */
async function setReferrer(
  tx: postgres.TransactionSql,
  id: string,
  referrer: string,
  changedAt: string | null = T0,
  writtenAt: string | null = T0,
) {
  await tx`update public.profiles set referred_by_user_id = ${referrer}::uuid where id = ${id}::uuid`;
  await tx`update public.profiles
           set referred_by_changed_at = ${changedAt}::timestamptz,
               referred_by_written_at = ${writtenAt}::timestamptz
           where id = ${id}::uuid`;
  await tx`insert into public.referral_edges (referee_user_id, referrer_user_id)
           values (${id}::uuid, ${referrer}::uuid)
           on conflict (referee_user_id) do update set referrer_user_id = excluded.referrer_user_id`;
}

class Rollback extends Error {}

/** 在交易內造鏈 X→R1→R2→R3（時點皆 T0）、跑 fn，最後回滾，不留資料。 */
async function withChain<T>(
  fn: (
    tx: postgres.TransactionSql,
    c: { x: string; r1: string; r2: string; r3: string },
  ) => Promise<T>,
): Promise<T> {
  const sql = postgres(DB_URL, { max: 1 });
  let out: T | undefined;
  try {
    await sql.begin(async (tx) => {
      const [x, r1, r2, r3] = [
        await insertAuthUser(tx),
        await insertAuthUser(tx),
        await insertAuthUser(tx),
        await insertAuthUser(tx),
      ];
      await setReferrer(tx, r2, r3);
      await setReferrer(tx, r1, r2);
      await setReferrer(tx, x, r1);
      out = await fn(tx, { x, r1, r2, r3 });
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  } finally {
    await sql.end();
  }
  return out as T;
}

async function gate(
  tx: postgres.TransactionSql,
  user: string,
  at: string | null,
  recipients: (string | null)[] | null,
): Promise<string | null> {
  const [r] = await tx`
    select public.referral_event_gate(${user}::uuid, ${at}::timestamptz, ${recipients}::uuid[]) as reason`;
  return r.reason as string | null;
}

async function stamp(
  tx: postgres.TransactionSql,
  id: string,
  changedAt: string | null,
  writtenAt: string | null,
) {
  await tx`update public.profiles
           set referred_by_changed_at = ${changedAt}::timestamptz,
               referred_by_written_at = ${writtenAt}::timestamptz
           where id = ${id}::uuid`;
}

type Case = {
  name: string;
  arrange: (
    tx: postgres.TransactionSql,
    c: { x: string; r1: string; r2: string; r3: string },
  ) => Promise<void>;
  at?: string | null;
  recipients?: (c: { x: string; r1: string; r2: string; r3: string }) => (string | null)[] | null;
  expected: string | null;
};

const CASES: Case[] = [
  { name: '鏈都早於事件', arrange: async () => {}, expected: null },
  {
    name: '付款人 changed_at 晚於事件',
    arrange: (tx, c) => stamp(tx, c.x, LATE, LATE),
    expected: 'changed_after',
  },
  {
    name: '付款人本人豁免（changed_at＝事件、written_at 晚）',
    arrange: (tx, c) => stamp(tx, c.x, T, LATE),
    expected: null,
  },
  {
    name: '付款人晚寫入、未豁免',
    arrange: (tx, c) => stamp(tx, c.x, T0, LATE),
    expected: 'changed_after',
  },
  {
    name: 'R1 changed_at 晚',
    arrange: (tx, c) => stamp(tx, c.r1, LATE, LATE),
    expected: 'changed_after',
  },
  {
    name: 'R1 只有 written_at 晚',
    arrange: (tx, c) => stamp(tx, c.r1, T0, LATE),
    expected: 'changed_after',
  },
  {
    name: 'R2 只有 written_at 晚',
    arrange: (tx, c) => stamp(tx, c.r2, T0, LATE),
    expected: 'changed_after',
  },
  {
    name: 'R3 晚（第 3 代收獎人本身不看）',
    arrange: (tx, c) => stamp(tx, c.r3, LATE, LATE),
    expected: null,
  },
  {
    name: 'R1 推薦邊與會員資料不一致',
    arrange: async (tx, c) => {
      await tx`update public.referral_edges set referrer_user_id = ${c.r3}::uuid where referee_user_id = ${c.r1}::uuid`;
    },
    expected: 'referrer_mismatch',
  },
  {
    name: 'R2 缺推薦邊',
    arrange: async (tx, c) => {
      await tx`delete from public.referral_edges where referee_user_id = ${c.r2}::uuid`;
    },
    expected: 'referrer_mismatch',
  },
  {
    name: '不一致＋R1 晚 → 不一致覆寫',
    arrange: async (tx, c) => {
      await stamp(tx, c.r1, LATE, LATE);
      await tx`delete from public.referral_edges where referee_user_id = ${c.r1}::uuid`;
    },
    expected: 'referrer_mismatch',
  },
  { name: '事件時點為 null', arrange: async () => {}, at: null, expected: 'changed_after' },
  {
    name: '事件時點為 null＋不一致（不早退）',
    arrange: async (tx, c) => {
      await tx`delete from public.referral_edges where referee_user_id = ${c.r1}::uuid`;
    },
    at: null,
    expected: 'referrer_mismatch',
  },
  {
    name: '付款人、R1、R2 時點皆 null（legacy）',
    arrange: async (tx, c) => {
      await stamp(tx, c.x, null, null);
      await stamp(tx, c.r1, null, null);
      await stamp(tx, c.r2, null, null);
    },
    expected: null,
  },
  {
    name: '成環那代為 null 不參與',
    arrange: (tx, c) => stamp(tx, c.r1, LATE, LATE),
    recipients: (c) => [null, c.r2, c.r3],
    expected: null,
  },
  {
    name: 'recipients 為 null 只看付款人',
    arrange: (tx, c) => stamp(tx, c.r1, LATE, LATE),
    recipients: () => null,
    expected: null,
  },
];

Deno.test('referral_event_gate：時點與推薦邊情境矩陣 → 原因代碼與後台同口徑', async () => {
  const got = await withChain(async (tx, c) => {
    const out: Record<string, string | null> = {};
    for (const k of CASES) {
      await tx`savepoint gate_case`;
      await k.arrange(tx, c);
      const recipients = k.recipients ? k.recipients(c) : [c.r1, c.r2, c.r3];
      out[k.name] = await gate(tx, c.x, k.at === undefined ? T : k.at, recipients);
      await tx`rollback to savepoint gate_case`;
    }
    return out;
  });
  assertEquals(got, Object.fromEntries(CASES.map((k) => [k.name, k.expected])));
});

Deno.test('referral_heal_gate_ok：收獎人取自 referral_award_chain → 上游晚換線即擋', async () => {
  const got = await withChain(async (tx, c) => {
    const ok = async () => {
      const [r] =
        await tx`select public.referral_heal_gate_ok(${c.x}::uuid, ${T}::timestamptz) as ok`;
      return r.ok as boolean;
    };
    const base = await ok();
    await tx`savepoint s`;
    await stamp(tx, c.r2, T0, LATE);
    const r2Late = await ok();
    await tx`rollback to savepoint s`;
    return { base, r2Late };
  });
  assertEquals(got, { base: true, r2Late: false });
});

Deno.test('referral_heal_gate_ok：成環（R1 的推薦人是付款人）→ 付款人仍適用本人豁免', async () => {
  const got = await withChain(async (tx, c) => {
    // 改成 X→R1→X：chain 第 2 代成環為 null，付款人不得被當成 R2 而失去豁免。
    await tx`update public.referral_edges set referrer_user_id = ${c.x}::uuid where referee_user_id = ${c.r1}::uuid`;
    await tx`update public.profiles set referred_by_user_id = ${c.x}::uuid where id = ${c.r1}::uuid`;
    await stamp(tx, c.r1, T0, T0);
    await stamp(tx, c.x, T, LATE);
    const [r] =
      await tx`select public.referral_heal_gate_ok(${c.x}::uuid, ${T}::timestamptz) as ok`;
    return r.ok as boolean;
  });
  assertEquals(got, true);
});

Deno.test('referral_event_gate／referral_heal_gate_ok：anon、authenticated 都沒有執行權', async () => {
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const rows = await sql`
      select r.role, f.sig, has_function_privilege(r.role, f.sig, 'EXECUTE') as can
      from (values ('anon'), ('authenticated')) r(role),
           (values ('public.referral_event_gate(uuid, timestamptz, uuid[])'),
                   ('public.referral_heal_gate_ok(uuid, timestamptz)')) f(sig)`;
    assertEquals(rows.filter((r) => r.can).map((r) => `${r.role} ${r.sig}`), []);
  } finally {
    await sql.end();
  }
});
