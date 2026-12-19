// ============================================================
// 推薦王任務續約領獎閘門（第 10 波 S1；W9-24 P2-3；業主 2026-12-19 人審 Q1／Q2／Q4／Q5）
//
// claim_referral_king_reward 發三代前過 referral_event_gate（與付款首次發獎、§8.3 自癒、§13.2 查帳同一規則），
// 事件時點＝本次領取（claimed_at）。被擋：續約照延展、credit 照標已領、三代不發、寫 error 告警
// 【獎金未發・請開 Claude 判定】任務續約 <claim_id 前 8 碼>（Q2 只擋錢）。沒有第 1 代不判不告警。
// 被擋後只補推薦邊 → 自癒依現況補發（Q4 維持）。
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
const CLAIM_RESULT_KEYS = ['activeUntil', 'gracePeriodEnd', 'subscriptionId', 'success'];

/** 由上而下建一條已付款的推薦鏈（index 0 為最上游），回傳各人 id。 */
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

/** 直接發一張未領 credit（不必真的推薦 8 人）。 */
async function grantCredit(sql: Sql, userId: string): Promise<string> {
  const [{ id }] = await sql`
    insert into public.referral_king_rewards (user_id, month_key, round_ordinal, status, granted_at)
    values (${userId}::uuid, '2099-01', 1, 'unclaimed', now()) returning id`;
  return id as string;
}

/** 讓某人的推薦邊消失（會員資料推薦人仍在）＝ referrer_mismatch。 */
async function dropEdge(sql: Sql, id: string) {
  await sql`delete from public.referral_edges where referee_user_id = ${id}::uuid`;
}

async function claimRewards(sql: Sql, claimId: string) {
  const rows = await sql`
    select generation, user_id, amount from public.reward_transactions
    where type = 'referral_reward' and source_claim_id = ${claimId}::uuid
    order by generation`;
  return rows.map((r) => [r.generation as number, r.user_id as string, r.amount as number]);
}

async function claimGatedAlerts(sql: Sql, claimId: string) {
  return await sql`
    select severity, message, context from public.system_alerts
    where source = 'claim_referral_king_reward'
      and context->>'kind' = 'reward_gated'
      and context->>'claim_id' = ${claimId}`;
}

async function rewardAmount(sql: Sql): Promise<number> {
  const [r] =
    await sql`select referral_reward_amount as a from public.reward_config where id = true`;
  return (r?.a ?? 100) as number;
}

/** 告警 LINE 只推前 60 字（W6-24）：行動、識別字、後果都要在裡面；任務續約不得出現付款口徑措辭。 */
function assertClaimAlertHead(message: string, claimId: string) {
  const head = message.slice(0, 60);
  assert(head.startsWith(GATED_PREFIX), message);
  assert(head.includes(`任務續約 ${claimId.slice(0, 8)}`), message);
  assert(head.includes('三代獎金未發'), message);
  assert(!message.includes('付款'), `任務續約告警不得用付款口徑：${message}`);
}

async function subEndOf(sql: Sql, userId: string): Promise<string> {
  const [r] = await sql`
    select end_date::text as e from public.subscriptions where user_id = ${userId}::uuid
    order by end_date desc limit 1`;
  return r.e as string;
}

// ------------------------------------------------------------
// 正向對照
// ------------------------------------------------------------

Deno.test('claim_referral_king_reward：推薦資料一致 → 三代依 reward_config 照發、無被擋告警', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [r3, r2, r1, me] = await paidChain(client, ids, [
      'KG 三代',
      'KG 二代',
      'KG 一代',
      'KG 領取',
    ]);
    const claimId = await grantCredit(sql, me);
    const { data, error } = await client.rpc('claim_referral_king_reward', {
      p_user_id: me,
      p_reward_id: claimId,
    });
    assertEquals(error, null);
    assertEquals(data?.success, true);
    assertEquals(Object.keys(data).sort(), CLAIM_RESULT_KEYS);
    const amt = await rewardAmount(sql);
    assertEquals(await claimRewards(sql, claimId), [[1, r1, amt], [2, r2, amt], [3, r3, amt]]);
    assertEquals((await claimGatedAlerts(sql, claimId)).length, 0);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('claim_referral_king_reward：領取者沒有推薦人 → 不發獎也不告警', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [me] = await paidChain(client, ids, ['KG 無推薦人']);
    const claimId = await grantCredit(sql, me);
    const { data, error } = await client.rpc('claim_referral_king_reward', {
      p_user_id: me,
      p_reward_id: claimId,
    });
    assertEquals(error, null);
    assertEquals(data?.success, true);
    assertEquals(await claimRewards(sql, claimId), []);
    assertEquals((await claimGatedAlerts(sql, claimId)).length, 0);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 被擋：只擋錢（Q2）＋事後一致性
// ------------------------------------------------------------

Deno.test('claim_referral_king_reward：第 1 代推薦資料不一致 → 續約照延、三代不發、寫判定告警', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, , r1, me] = await paidChain(client, ids, [
      'KG1 三代',
      'KG1 二代',
      'KG1 一代',
      'KG1 領取',
    ]);
    await dropEdge(sql, r1);
    const claimId = await grantCredit(sql, me);
    const endBefore = await subEndOf(sql, me);

    const { data, error } = await client.rpc('claim_referral_king_reward', {
      p_user_id: me,
      p_reward_id: claimId,
    });
    assertEquals(error, null);
    assertEquals(data?.success, true, '續約照完成（Q2）');
    assertEquals(Object.keys(data).sort(), CLAIM_RESULT_KEYS, '回應不洩漏被擋');
    assert((await subEndOf(sql, me)) > endBefore, '效期照延');
    const [credit] = await sql`
      select status from public.referral_king_rewards where id = ${claimId}::uuid`;
    assertEquals(credit.status, 'claimed');

    assertEquals(await claimRewards(sql, claimId), [], '三代一筆都不發');
    const alerts = await claimGatedAlerts(sql, claimId);
    assertEquals(alerts.length, 1);
    assertEquals(alerts[0].severity, 'error');
    assertEquals(alerts[0].context.reason, 'referrer_mismatch');
    assertEquals(alerts[0].context.referee, me);
    assertClaimAlertHead(alerts[0].message as string, claimId);

    // 重複點領取：冪等早退，不重寫告警。
    await client.rpc('claim_referral_king_reward', { p_user_id: me, p_reward_id: claimId });
    assertEquals((await claimGatedAlerts(sql, claimId)).length, 1, '同一 claim 不重寫告警');

    // 資料未修：自癒照樣不補（同一閘門）。
    const { error: repErr } = await client.rpc('repair_orphaned_claim_rewards', { p_user_id: me });
    assertEquals(repErr, null);
    assertEquals(await claimRewards(sql, claimId), [], '自癒不補');

    // 後台查帳：這筆任務續約三代皆「無法判定」。
    const [ev] = await sql`
      select public.admin_referral_evaluate_event(
        rkr.user_id, 'claim', rkr.claimed_at, null, rkr.id,
        (select array_agg(c.recipient_id order by c.generation) from public.referral_award_chain(rkr.user_id) c),
        (select array_agg(c.stop_reason order by c.generation) from public.referral_award_chain(rkr.user_id) c)
      ) as out
      from public.referral_king_rewards rkr where rkr.id = ${claimId}::uuid`;
    assertEquals(
      (ev.out as { result: string }[]).map((g) => g.result),
      ['undeterminable', 'undeterminable', 'undeterminable'],
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('claim_referral_king_reward：第 2 代推薦資料不一致 → 三代不發、告警原因 referrer_mismatch', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, r2, , me] = await paidChain(client, ids, [
      'KG2 三代',
      'KG2 二代',
      'KG2 一代',
      'KG2 領取',
    ]);
    await dropEdge(sql, r2);
    const claimId = await grantCredit(sql, me);
    const { data, error } = await client.rpc('claim_referral_king_reward', {
      p_user_id: me,
      p_reward_id: claimId,
    });
    assertEquals(error, null);
    assertEquals(data?.success, true);
    assertEquals(await claimRewards(sql, claimId), []);
    const alerts = await claimGatedAlerts(sql, claimId);
    assertEquals(alerts.length, 1);
    assertEquals(alerts[0].context.reason, 'referrer_mismatch');
    assertClaimAlertHead(alerts[0].message as string, claimId);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('claim_referral_king_reward：第 1 代推薦人在領取當下之後才寫入 → 視同被擋（changed_after）', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, r1, me] = await paidChain(client, ids, ['KGC 二代', 'KGC 一代', 'KGC 領取']);
    // 模擬「領取交易開始後、讀閘門前另一交易提交的換線」：寫入時點晚於本次領取（直接改欄位不經觸發器）。
    await sql`update public.profiles set referred_by_written_at = now() + interval '1 hour'
              where id = ${r1}::uuid`;
    const claimId = await grantCredit(sql, me);
    const { data, error } = await client.rpc('claim_referral_king_reward', {
      p_user_id: me,
      p_reward_id: claimId,
    });
    assertEquals(error, null);
    assertEquals(data?.success, true);
    assertEquals(await claimRewards(sql, claimId), []);
    const alerts = await claimGatedAlerts(sql, claimId);
    assertEquals(alerts.length, 1);
    assertEquals(alerts[0].context.reason, 'changed_after');
    assertClaimAlertHead(alerts[0].message as string, claimId);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('claim_referral_king_reward：閘門本身擲錯 → fail-closed 不發、告警原因 gate_error', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, me] = await paidChain(client, ids, ['KGE 一代', 'KGE 領取']);
    const claimId = await grantCredit(sql, me);
    const rollback = new Error('KGE rollback');
    // 故障注入只在這個交易內（DDL 隨交易回滾）；保留原參數名，否則 create or replace 會擲錯。
    await sql.begin(async (tx) => {
      await tx`
        create or replace function public.referral_event_gate(
          p_user uuid, p_at timestamptz, p_recipients uuid[])
        returns text language plpgsql as $$
        begin raise exception 'KGE 閘門故障注入'; end $$`;
      const [r] =
        await tx`select public.claim_referral_king_reward(${me}::uuid, ${claimId}::uuid) as out`;
      assertEquals(r.out.success, true, '閘門出錯不回滾續約');
      const [n] = await tx`
        select count(*)::int as n from public.reward_transactions
        where type = 'referral_reward' and source_claim_id = ${claimId}::uuid`;
      assertEquals(n.n, 0, 'fail-closed：不發');
      const [a] = await tx`
        select message, context->>'reason' as reason from public.system_alerts
        where source = 'claim_referral_king_reward' and context->>'kind' = 'reward_gated'
          and context->>'claim_id' = ${claimId}`;
      assertEquals(a?.reason, 'gate_error');
      assertClaimAlertHead(a.message as string, claimId);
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
// 收尾：裁補（手冊第 3 步）與只補推薦邊後的自癒（Q4 維持）
// ------------------------------------------------------------

Deno.test('claim_referral_king_reward：被擋後依手冊以 source_claim_id 補發 → 可寫入且重補撞冪等索引', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, r1, me] = await paidChain(client, ids, ['KGM 二代', 'KGM 一代', 'KGM 領取']);
    await dropEdge(sql, r1);
    const claimId = await grantCredit(sql, me);
    await client.rpc('claim_referral_king_reward', { p_user_id: me, p_reward_id: claimId });
    assertEquals(await claimRewards(sql, claimId), [], '前置：被擋');

    const amt = await rewardAmount(sql);
    const manual = () =>
      sql`
      insert into public.reward_transactions
        (user_id, type, amount, generation, referee_user_id, subscription_id, source_claim_id,
         description, referee_name, referee_referrer_name)
      values (${r1}::uuid, 'referral_reward', ${amt}, 1, ${me}::uuid, null, ${claimId}::uuid,
              '推薦獎勵（第 1 代，人工補發）', (select name from public.profiles where id = ${me}::uuid), null)`;
    await manual();
    assertEquals(await claimRewards(sql, claimId), [[1, r1, amt]]);
    let dup = '';
    await manual().catch((e: { code?: string }) => {
      dup = e.code ?? '';
    });
    assertEquals(dup, '23505', '同鍵重補撞唯一索引');
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('repair_orphaned_claim_rewards：被擋後只補回推薦邊 → 依現況補發三代（Q4）', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [r3, r2, r1, me] = await paidChain(client, ids, [
      'KGH 三代',
      'KGH 二代',
      'KGH 一代',
      'KGH 領取',
    ]);
    await dropEdge(sql, r1);
    const claimId = await grantCredit(sql, me);
    await client.rpc('claim_referral_king_reward', { p_user_id: me, p_reward_id: claimId });
    assertEquals(await claimRewards(sql, claimId), [], '前置：被擋');

    await sql`insert into public.referral_edges (referee_user_id, referrer_user_id)
              values (${r1}::uuid, ${r2}::uuid)`;
    const { error } = await client.rpc('repair_orphaned_claim_rewards', { p_user_id: me });
    assertEquals(error, null);
    const amt = await rewardAmount(sql);
    assertEquals(await claimRewards(sql, claimId), [[1, r1, amt], [2, r2, amt], [3, r3, amt]]);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 告警函式：5 參數簽章、權限、付款口徑不變
// ------------------------------------------------------------

Deno.test('log_referral_reward_gated：改為 5 參數簽章且不授權 anon／authenticated', async () => {
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [r] = await sql`
      select to_regprocedure('public.log_referral_reward_gated(uuid,uuid,text,uuid[],uuid)') is not null as five,
             to_regprocedure('public.log_referral_reward_gated(uuid,uuid,text,uuid[])') is not null as four`;
    assertEquals([r.five, r.four], [true, false], '只留 5 參數版（4 參數版 drop，避免多載）');
    const [p] = await sql`
      select has_function_privilege('anon', 'public.log_referral_reward_gated(uuid,uuid,text,uuid[],uuid)', 'execute') as anon,
             has_function_privilege('authenticated', 'public.log_referral_reward_gated(uuid,uuid,text,uuid[],uuid)', 'execute') as auth`;
    assertEquals([p.anon, p.auth], [false, false]);
  } finally {
    await sql.end();
  }
});

Deno.test('apply_referral_side_effects：付款被擋告警全文為 Q4 口徑、context 鍵集合維持原樣', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, r1] = await paidChain(client, ids, ['KGP 二代', 'KGP 一代']);
    await dropEdge(sql, r1);
    const x = await createTestUser(client, {
      name: 'KGP 付款人',
      referredByCode: await getActiveReferralCode(client, r1),
    });
    ids.push(x.id);
    const { tradeNo, error } = await payForUser(client, x.id);
    assertEquals(error, null);
    const [a] = await sql`
      select message, context from public.system_alerts
      where source = 'apply_referral_side_effects' and context->>'kind' = 'reward_gated'
        and context->>'referee' = ${x.id}`;
    assert(a, '付款被擋應有告警');
    assertEquals(
      a.message,
      // 第 10 波 S3（W10-10）：結尾與任務續約同口徑（業主 Q4），不再寫「系統不自動補發」。
      `${GATED_PREFIX}單號 ${tradeNo} 三代獎金未發：推薦人資料兩處不一致，` +
        '目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷。' +
        '下一步：開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉第 2 步判定是否補發' +
        '（後台推薦樹此筆為「無法判定」）。',
    );
    assertEquals(
      Object.keys(a.context).sort(),
      ['kind', 'reason', 'recipients', 'referee', 'subscription_id', 'trade_no'],
    );
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// 實作審查補測（偏離 §2.4 的 fail-closed 分支、claim 口徑去重）
// ------------------------------------------------------------

Deno.test('claim_referral_king_reward：沒有推薦人但閘門擲錯 → 仍視同被擋並告警 gate_error', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [me] = await paidChain(client, ids, ['KGN 無推薦人']);
    const claimId = await grantCredit(sql, me);
    const rollback = new Error('KGN rollback');
    await sql.begin(async (tx) => {
      await tx`
        create or replace function public.referral_award_chain(p_referee uuid)
        returns table (generation int, recipient_id uuid, stop_reason text)
        language plpgsql as $$
        begin raise exception 'KGN 收獎人查詢故障注入'; end $$`;
      const [r] =
        await tx`select public.claim_referral_king_reward(${me}::uuid, ${claimId}::uuid) as out`;
      assertEquals(r.out.success, true);
      const [a] = await tx`
        select context->>'reason' as reason from public.system_alerts
        where source = 'claim_referral_king_reward' and context->>'kind' = 'reward_gated'
          and context->>'claim_id' = ${claimId}`;
      assertEquals(a?.reason, 'gate_error', '收獎人查不到時不得判成沒有第 1 代而放行');
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('log_referral_reward_gated：任務續約同 claim 不重寫，且不被同 source 的發獎失敗告警吞掉', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [me] = await paidChain(client, ids, ['KGD 領取']);
    const claimId = await grantCredit(sql, me);
    // 同 source、同 referee、同 claim 的發獎失敗告警（kind 不是 reward_gated）先在。
    await sql`select public.log_system_alert('claim_referral_king_reward', 'error', 'KGD 失敗告警',
                jsonb_build_object('referee', ${me}::uuid, 'claim_id', ${claimId}::uuid))`;
    await sql`select public.log_referral_reward_gated(${me}::uuid, null, 'referrer_mismatch',
                array[null, null, null]::uuid[], ${claimId}::uuid)`;
    await sql`select public.log_referral_reward_gated(${me}::uuid, null, 'referrer_mismatch',
                array[null, null, null]::uuid[], ${claimId}::uuid)`;
    assertEquals((await claimGatedAlerts(sql, claimId)).length, 1);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// ------------------------------------------------------------
// #573 Copilot 審查：log_system_alert 吞 INSERT 錯誤，精簡版退路形同虛設；任務續約措辭須反映 Q4 自癒
// ------------------------------------------------------------

Deno.test('claim_referral_king_reward：完整版被擋告警寫入失敗 → 退回精簡版告警，續約照完成', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [, r1, me] = await paidChain(client, ids, ['KGF 二代', 'KGF 一代', 'KGF 領取']);
    await dropEdge(sql, r1);
    const claimId = await grantCredit(sql, me);
    const rollback = new Error('KGF rollback');
    await sql.begin(async (tx) => {
      // 只讓「完整版」寫入失敗（沒有 degraded 鍵者），精簡版放行。
      await tx`
        create function pg_temp.kgf_block_full() returns trigger language plpgsql as $$
        begin
          if new.source = 'claim_referral_king_reward' and new.context->>'kind' = 'reward_gated'
             and new.context->>'degraded' is null then
            raise exception 'KGF 完整版寫入故障注入';
          end if;
          return new;
        end $$`;
      await tx`create trigger kgf_block_full before insert on public.system_alerts
               for each row execute function pg_temp.kgf_block_full()`;
      const [r] =
        await tx`select public.claim_referral_king_reward(${me}::uuid, ${claimId}::uuid) as out`;
      assertEquals(r.out.success, true, '告警壞掉不回滾續約');
      const rows = await tx`
        select message, context->>'degraded' as degraded from public.system_alerts
        where source = 'claim_referral_king_reward' and context->>'kind' = 'reward_gated'
          and context->>'claim_id' = ${claimId}`;
      assertEquals(rows.length, 1, '完整版寫不進去時必須有精簡版');
      assertEquals(rows[0].degraded, 'true');
      assert(
        (rows[0].message as string).startsWith(`${GATED_PREFIX}任務續約 ${claimId.slice(0, 8)}`),
      );
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('log_referral_reward_gated：任務續約告警寫明自癒可能補發、仍須人工核銷，不寫「系統不自動補發」', async () => {
  const client = adminClient();
  const ids: string[] = [];
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [me] = await paidChain(client, ids, ['KGW 領取']);
    const claimId = await grantCredit(sql, me);
    await sql`select public.log_referral_reward_gated(${me}::uuid, null, 'referrer_mismatch',
                array[null, null, null]::uuid[], ${claimId}::uuid)`;
    const [a] = await claimGatedAlerts(sql, claimId);
    const msg = a.message as string;
    assert(!msg.includes('系統不自動補發'), msg);
    assert(msg.includes('自動補發') && msg.includes('核銷'), msg);
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});
