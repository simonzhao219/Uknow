// ============================================================
// 第 9 波 S4 調查：§8.3 自癒閘門（repair_orphaned_payments）與交易層付款時點。
//
// 這支只釘「現行行為」，不改產品碼；修不修、怎麼修由業主裁（見 PR 內文）。
//   U4（W8-19）：set_config('uknow.referred_by_changed_at', …, true) 活到交易結束。
//     同一交易接連處理兩位會員時，有設時點的寫入點各記自己的時點；
//     沒設時點的寫入若排在後面，就會沿用前一筆的付款時點（機制存在，現行無此路徑）。
//   W8-16（Q3）：閘門只看付款人本人的 referred_by_changed_at。
//     晚到換線窗口內的另一筆付款、上游（第 1 代的推薦人）事後換線，自癒都照現況補發。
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
// W8-16：自癒閘門只看付款人本人的 changed_at
// ------------------------------------------------------------

Deno.test('W8-16 現行：晚到換線窗口內另一筆付款缺第 1 代 → 自癒補給新推薦人', async () => {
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
      [newRef.id],
      '現行閘門看 changed_at 放行，補給 T2 當下尚未生效的新推薦人',
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('W8-16 現行：第 1 代的推薦人在付款後才換線 → 自癒把第 2 代補給新上游', async () => {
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
      await recipientOf(client, x.id, sub, 2),
      [newTop.id],
      '閘門不看上游的換線時點（changed_at、written_at 都不看），照現況補給新上游',
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});
