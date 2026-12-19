// ============================================================
// 付款路徑「獎金未發・請開 Claude 判定」告警收尾（第 10 波 S3；W10-6(a)、W10-9、W10-10）
//
// 1. 付款口徑完整版告警改直接 insert：log_system_alert 吞 INSERT 例外，apply_referral_side_effects 3b-bis 的
//    精簡版退路（degraded=true）原本接不到「完整版寫不進去」——錢沒發卻可能沒有任何告警。
// 2. 付款口徑結尾與任務續約同口徑（業主 Q4）：目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷。
// 3. gate_error 時後台推薦樹依現況重判，不一定顯示「無法判定」（可能是「缺漏」）：括號句依原因分流（兩種口徑）。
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
const Q4_TAIL = '目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷。';
const NEXT_STEP =
  '下一步：開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉第 2 步判定是否補發';
const AUDIT_UNDETERMINABLE = '（後台推薦樹此筆為「無法判定」）。';
const AUDIT_GATE_ERROR = '（閘門出錯時後台推薦樹依現況重判，可能顯示「缺漏」，以本告警為準）。';

/** 與正式單號同長（20 碼英數）。 */
function tradeNo20(): string {
  return `S3${crypto.randomUUID().replaceAll('-', '').slice(0, 18).toUpperCase()}`;
}

/**
 * 第 2 代 → 第 1 代已付款，第 1 代推薦邊刪掉（referrer_mismatch），再讓付款人以第 1 代的碼付款：
 * 付款被閘門擋下、已有一則完整版告警。回傳付款人、訂閱與單號（付款時點在 SQL 內以子查詢取，免 driver 截成毫秒）。
 */
async function gatedPayment(client: Client, sql: Sql, ids: string[], tag: string) {
  let up: string | undefined;
  for (const name of [`${tag} 二代`, `${tag} 一代`]) {
    const u = await createTestUser(client, {
      name,
      ...(up ? { referredByCode: await getActiveReferralCode(client, up) } : {}),
    });
    ids.push(u.id);
    assertEquals((await payForUser(client, u.id)).error, null, `前置：${name} 付款`);
    up = u.id;
  }
  await sql`delete from public.referral_edges where referee_user_id = ${up!}::uuid`;
  const x = await createTestUser(client, {
    name: `${tag} 付款人`,
    referredByCode: await getActiveReferralCode(client, up!),
  });
  ids.push(x.id);
  const trade = tradeNo20();
  assertEquals((await payForUser(client, x.id, { tradeNo: trade })).error, null);
  const [s] = await sql`
    select s.id from public.subscriptions s where s.payment_transaction_id = ${trade}`;
  assert(s, '前置：開通');
  return { referee: x.id, sub: s.id as string, trade };
}

async function openGatedAlerts(sql: Sql, referee: string) {
  return await sql`
    select message, context from public.system_alerts
    where source = 'apply_referral_side_effects' and context->>'kind' = 'reward_gated'
      and context->>'referee' = ${referee} and resolved_at is null`;
}

/** before-insert trigger 故障注入（只存在於呼叫端的交易內）。p_only_full＝只擋完整版（沒有 degraded 鍵者）。 */
async function blockGatedInsert(tx: Sql, onlyFull: boolean) {
  await tx.unsafe(`
    create function pg_temp.s3_block() returns trigger language plpgsql as $$
    begin
      if new.source = 'apply_referral_side_effects' and new.context->>'kind' = 'reward_gated'
         ${onlyFull ? "and new.context->>'degraded' is null" : ''} then
        raise exception 'S3 告警 INSERT 故障注入';
      end if;
      return new;
    end $$`);
  await tx`create trigger s3_block before insert on public.system_alerts
           for each row execute function pg_temp.s3_block()`;
}

// ------------------------------------------------------------
// 1. 精簡版退路（W10-6(a)）
// ------------------------------------------------------------

Deno.test('apply_referral_side_effects：完整版被擋告警 INSERT 擲錯 → 退回精簡版告警、周邊照完成', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const { referee, sub, trade } = await gatedPayment(client, sql, ids, 'S3F');
    const rollback = new Error('S3F rollback');
    await sql.begin(async (tx) => {
      // 前置那則完整版標處理，重跑才會再寫（去重只看未處理）。
      await tx`update public.system_alerts set resolved_at = now()
               where context->>'kind' = 'reward_gated' and context->>'referee' = ${referee}`;
      await blockGatedInsert(tx as unknown as Sql, true);
      const [r] = await tx`select public.apply_referral_side_effects(${referee}::uuid, ${sub}::uuid,
                             (select completed_at from public.payment_orders
                              where transaction_id = ${trade})) as out`;
      assertEquals(r.out.success, true, '告警壞掉不回滾周邊');
      assert((r.out.applied as string[]).includes('reward_gated'), JSON.stringify(r.out));
      const rows = await openGatedAlerts(tx as unknown as Sql, referee);
      assertEquals(rows.length, 1, '完整版寫不進去時必須有精簡版');
      assertEquals(rows[0].context.degraded, true);
      assertEquals(rows[0].context.trade_no, trade);
      assert((rows[0].message as string).startsWith(`${GATED_PREFIX}單號 ${trade} 三代獎金未發`));
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('apply_referral_side_effects：完整版與精簡版告警都寫不進去 → 不擲錯、周邊照完成', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const { referee, sub, trade } = await gatedPayment(client, sql, ids, 'S3B');
    const rollback = new Error('S3B rollback');
    await sql.begin(async (tx) => {
      await tx`update public.system_alerts set resolved_at = now()
               where context->>'kind' = 'reward_gated' and context->>'referee' = ${referee}`;
      await blockGatedInsert(tx as unknown as Sql, false);
      const [r] = await tx`select public.apply_referral_side_effects(${referee}::uuid, ${sub}::uuid,
                             (select completed_at from public.payment_orders
                              where transaction_id = ${trade})) as out`;
      assertEquals(r.out.success, true);
      assert((r.out.applied as string[]).includes('reward_gated'), JSON.stringify(r.out));
      assertEquals((await openGatedAlerts(tx as unknown as Sql, referee)).length, 0);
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
// 2、3. 告警句（業主 Q4；gate_error 後台標籤）
// ------------------------------------------------------------

Deno.test('log_referral_reward_gated：付款 gate_error → 全文寫 Q4 口徑、後台可能顯示「缺漏」', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const x = await createTestUser(client, { name: 'S3E 付款人' });
    ids.push(x.id);
    await sql`select public.log_referral_reward_gated(${x.id}::uuid, null, 'gate_error',
                array[null, null, null]::uuid[])`;
    const [a] = await openGatedAlerts(sql, x.id);
    assertEquals(
      a?.message,
      `${GATED_PREFIX}單號 （查無單號） 三代獎金未發：閘門判定出錯，${Q4_TAIL}${NEXT_STEP}${AUDIT_GATE_ERROR}`,
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('log_referral_reward_gated：任務續約 gate_error → 後台可能顯示「缺漏」、不寫「無法判定」', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const x = await createTestUser(client, { name: 'S3K 領取' });
    ids.push(x.id);
    const claimId = crypto.randomUUID();
    await sql`select public.log_referral_reward_gated(${x.id}::uuid, null, 'gate_error',
                null::uuid[], ${claimId}::uuid)`;
    const [a] = await sql`
      select message from public.system_alerts
      where source = 'claim_referral_king_reward' and context->>'claim_id' = ${claimId}`;
    assertEquals(
      a?.message,
      `${GATED_PREFIX}任務續約 ${
        claimId.slice(0, 8)
      } 三代獎金未發：閘門判定出錯，${Q4_TAIL}${NEXT_STEP}${AUDIT_GATE_ERROR}`,
    );
    assert(!(a.message as string).includes(AUDIT_UNDETERMINABLE));
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});
