// ============================================================
// 金流路徑出錯時看得見（第 11 波 S1；W10-6(a) 殘餘、W10-12）
//
// 1. log_system_alert 的最後防線：它吞掉 INSERT 例外（告警不得讓呼叫端失敗），原本完全無聲。
//    寫不進去時改 raise warning（source、severity、sqlstate、context），進 postgres log 可被監看；
//    呼叫端仍不擲錯。57014（query_canceled）不在 others 內，照舊穿透（見 migration 檔頭）。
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

type Sql = postgres.Sql;
type Notice = { severity?: string; message?: string };

/** 只存在於呼叫端交易內的 before-insert 故障注入：source 相符就擲 errcode。 */
async function blockAlertInsert(tx: Sql, source: string, errcode: string) {
  await tx.unsafe(`
    create function pg_temp.s1_block() returns trigger language plpgsql as $$
    begin
      if new.source = '${source}' then
        raise exception 'S1 告警 INSERT 故障注入' using errcode = '${errcode}';
      end if;
      return new;
    end $$`);
  await tx`create trigger s1_block before insert on public.system_alerts
           for each row execute function pg_temp.s1_block()`;
}

/** 在一個會被回滾的交易內跑 fn，收集期間的 notice。 */
async function inRolledBackTx(fn: (tx: Sql) => Promise<void>): Promise<Notice[]> {
  const notices: Notice[] = [];
  const sql = postgres(DB_URL, { max: 1, onnotice: (n) => notices.push(n as Notice) });
  const rollback = new Error('S1 rollback');
  try {
    await sql.begin(async (tx) => {
      await fn(tx as unknown as Sql);
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
  }
  return notices;
}

// ------------------------------------------------------------
// 1. log_system_alert 最後防線（W10-6(a) 殘餘）
// ------------------------------------------------------------

Deno.test('log_system_alert：INSERT 擲錯 → 不擲錯、raise warning 帶 source／sqlstate／單號', async () => {
  const notices = await inRolledBackTx(async (tx) => {
    await blockAlertInsert(tx, 's1_lastline', '23514');
    await tx`select public.log_system_alert('s1_lastline', 'error', '測試告警',
               jsonb_build_object('trade_no', 'S1TRADE0001'))`;
    const [{ n }] = await tx`select count(*)::int as n from public.system_alerts
                             where source = 's1_lastline'`;
    assertEquals(n, 0, '前置：注入生效、告警確實沒寫進去');
  });
  const w = notices.filter((n) =>
    n.severity === 'WARNING' && n.message?.includes('log_system_alert')
  );
  assertEquals(w.length, 1, JSON.stringify(notices));
  const msg = w[0].message!;
  for (const part of ['source=s1_lastline', 'severity=error', 'sqlstate=23514', 'S1TRADE0001']) {
    assert(msg.includes(part), `warning 缺 ${part}：${msg}`);
  }
});

// #579 Copilot：jsonb 依鍵長再字典序輸出，trade_no 排在 rewards 之後；長 rewards 會讓 context 截斷切掉單號。
Deno.test('log_system_alert：context 過長被截斷 → 單號仍獨立出現在 warning', async () => {
  const notices = await inRolledBackTx(async (tx) => {
    await blockAlertInsert(tx, 's1_lastline_long', '23514');
    await tx`select public.log_system_alert('s1_lastline_long', 'error', '測試告警',
               jsonb_build_object('trade_no', 'S1TRADE0002',
                 'rewards', (select jsonb_agg(repeat('r', 50)) from generate_series(1, 20))))`;
  });
  const [w] = notices.filter((n) => n.message?.includes('log_system_alert'));
  assert(w?.message?.includes('trade_no=S1TRADE0002'), JSON.stringify(notices));
});

Deno.test('log_system_alert：INSERT 成功 → 不發 warning', async () => {
  const notices = await inRolledBackTx(async (tx) => {
    await tx`select public.log_system_alert('s1_lastline_ok', 'warning', '測試告警', '{}'::jsonb)`;
    const [{ n }] = await tx`select count(*)::int as n from public.system_alerts
                             where source = 's1_lastline_ok'`;
    assertEquals(n, 1);
  });
  assertEquals(notices.filter((n) => n.message?.includes('log_system_alert')).length, 0);
});

Deno.test('log_system_alert：INSERT 遇 57014 → 照舊穿透給呼叫端（不吞、不續跑）', async () => {
  await inRolledBackTx(async (tx) => {
    await blockAlertInsert(tx, 's1_lastline_qc', '57014');
    const err =
      await tx`select public.log_system_alert('s1_lastline_qc', 'error', '測試告警', '{}'::jsonb)`
        .then(() => null, (e) => e as { code?: string });
    assertEquals(err?.code, '57014');
  });
});

// ------------------------------------------------------------
// 2. process_successful_payment 周邊段的 57014（W10-12）
//    注入：before-insert trigger 對付款人睡 2s，交易內 statement_timeout 500ms。
//    第 3 段（apply_referral_side_effects）逾時 → 付款照完成、周邊整段回滾、寫告警；新語句的自癒補回。
//    第 4 段（停權付款告警）逾時 → 付款照完成。
// ------------------------------------------------------------

type Client = ReturnType<typeof adminClient>;

/** 已付款的推薦人＋被他推薦、尚未付款的付款人；回傳付款人與一筆 pending 單號。 */
async function referredPayer(client: Client, sql: Sql, ids: string[], tag: string) {
  const r = await createTestUser(client, { name: `${tag} 推薦人` });
  ids.push(r.id);
  assertEquals((await payForUser(client, r.id)).error, null, '前置：推薦人付款');
  const x = await createTestUser(client, {
    name: `${tag} 付款人`,
    referredByCode: await getActiveReferralCode(client, r.id),
  });
  ids.push(x.id);
  const trade = `S1${crypto.randomUUID().replaceAll('-', '').slice(0, 18).toUpperCase()}`;
  await sql`insert into public.payment_orders (user_id, amount, status, payment_method, transaction_id)
            values (${x.id}::uuid, 1200, 'pending', 'payuni', ${trade})`;
  return { referrer: r.id, payer: x.id, trade };
}

/** 只存在於呼叫端交易內：table 的 before-insert，符合 cond 的列睡 2s。 */
async function sleepOnInsert(tx: Sql, table: string, cond: string) {
  await tx.unsafe(`
    create function pg_temp.s1_sleep() returns trigger language plpgsql as $$
    begin
      if ${cond} then perform pg_sleep(2); end if;
      return new;
    end $$`);
  await tx.unsafe(`create trigger s1_sleep before insert on public.${table}
                   for each row execute function pg_temp.s1_sleep()`);
}

async function payUnderTimeout(tx: Sql, payer: string, trade: string, payTime?: string) {
  const response = JSON.stringify({ Status: 'SUCCESS', ...(payTime ? { PayTime: payTime } : {}) });
  // savepoint：RPC 擲錯時只回滾到這裡，交易仍可續查（斷言訊息才看得到）。
  const r = await (tx as unknown as postgres.TransactionSql).savepoint(async (sp) => {
    await sp`set local statement_timeout = '500ms'`;
    const [row] = await sp`select public.process_successful_payment(${payer}::uuid, ${trade},
                             ${trade}, ${response}::text::jsonb) as out`;
    return row.out as { success: boolean };
  }).then(
    (out) => ({ out, code: null as string | null }),
    (e) => ({ out: null, code: ((e as { code?: string }).code ?? '?') as string | null }),
  );
  await tx`set local statement_timeout = 0`;
  return r;
}

/** 第 3 段（周邊）失敗告警。 */
async function sideEffectAlerts(tx: Sql, trade: string) {
  return await tx`select severity, message, context from public.system_alerts
                  where source = 'process_successful_payment' and context->>'trade_no' = ${trade}`;
}

/** W11-9：57014 的行動句（LINE 只取前 60 字：行動＋單號＋後果）；不斷言沒發，自癒可能已緊接著補上。 */
function timeoutMessage(trade: string): string {
  return `【獎金可能未發・請開 Claude 核對】單號 ${trade} 發獎逾時，請先查是否已補。` +
    '會員已開通；這筆的三代獎金、任務進度與首購推薦碼、推薦連結整段沒寫成，系統可能已緊接著自動補上，' +
    '也可能要等會員重新載入個人頁。下一步：開一個 Claude Code session，' +
    '請它依 supabase/README〈補發漏發獎金〉的「發獎逾時」核對，不要直接補發。';
}

Deno.test('process_successful_payment：周邊段逾時（57014）→ 付款照完成、三代整段回滾、寫告警', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  const rollback = new Error('S1Q1 rollback');
  try {
    const { payer, trade } = await referredPayer(client, sql, ids, 'S1Q1');
    await sql.begin(async (t) => {
      const tx = t as unknown as Sql;
      await sleepOnInsert(tx, 'reward_transactions', `new.referee_user_id = '${payer}'::uuid`);
      const r = await payUnderTimeout(tx, payer, trade);
      assertEquals(r.code, null, '周邊逾時不得讓付款整筆擲錯');
      assertEquals(r.out?.success, true);
      const [o] =
        await tx`select status from public.payment_orders where transaction_id = ${trade}`;
      assertEquals(o.status, 'completed');
      const [{ subs }] = await tx`select count(*)::int as subs from public.subscriptions
                                  where user_id = ${payer}::uuid`;
      assertEquals(subs, 1, '訂閱照建立');
      const [{ rw, codes }] = await tx`select
          (select count(*)::int from public.reward_transactions where referee_user_id = ${payer}::uuid) as rw,
          (select count(*)::int from public.referral_codes where user_id = ${payer}::uuid) as codes`;
      assertEquals({ rw, codes }, { rw: 0, codes: 0 }, '周邊整段回滾（推薦碼、三代都不留半寫）');
      const alerts = await sideEffectAlerts(tx, trade);
      assertEquals(alerts.length, 1, '要有周邊失敗告警');
      const [a] = alerts;
      assertEquals(a.severity, 'error', '57014 改前是推 LINE＋自動重試，不得降成 warning（W11-9）');
      assertEquals(a.message, timeoutMessage(trade));
      const head = (a.message as string).slice(0, 60);
      assert(head.includes(trade) && head.endsWith('請先查是否已補'), `LINE 只取前 60 字：${head}`);
      assertEquals(a.context.sqlstate, '57014');
      // 人工 pg_cancel_backend 的 sqlstate 相同，只有 sqlerrm 分得出來。
      assert(String(a.context.sqlerrm).includes('statement timeout'), JSON.stringify(a.context));

      // 新語句、新計時：移除注入後自癒補回。
      await tx`drop trigger s1_sleep on public.reward_transactions`;
      await tx`select public.repair_orphaned_payments(${payer}::uuid)`;
      const [{ gen1, code2 }] = await tx`select
          (select count(*)::int from public.reward_transactions
            where referee_user_id = ${payer}::uuid and generation = 1) as gen1,
          (select count(*)::int from public.referral_codes
            where user_id = ${payer}::uuid and status = 'active') as code2`;
      assertEquals({ gen1, code2 }, { gen1: 1, code2: 1 }, '自癒補發第 1 代、補建推薦碼');
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('process_successful_payment：周邊段遇其他錯誤 → 付款照完成、告警維持 warning 與原訊息', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  const rollback = new Error('S1Q9 rollback');
  try {
    const { payer, trade } = await referredPayer(client, sql, ids, 'S1Q9');
    await sql.begin(async (t) => {
      const tx = t as unknown as Sql;
      // apply 內層各段自己接 others；要讓錯誤到達第 3 段，直接換掉整支（只在本交易內）。
      await tx.unsafe(`
        create or replace function public.apply_referral_side_effects(
          p_user_id uuid, p_subscription_id uuid, p_paid_at timestamptz default null)
        returns jsonb language plpgsql security definer set search_path = public as $$
        begin raise exception 'S1 周邊故障注入' using errcode = '23514'; end $$`);
      const r = await payUnderTimeout(tx, payer, trade);
      assertEquals(r.out?.success, true, `付款照完成（${r.code}）`);
      const alerts = await sideEffectAlerts(tx, trade);
      assertEquals(alerts.map((a) => [a.severity, a.message, a.context.sqlstate]), [
        ['warning', 'S1 周邊故障注入', '23514'],
      ]);
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

// #579 審查 P1-1 情境 A：閘門擋下的 error 隨第 3 段回滾消失、自癒同一閘門也不補——至少要留下這則 error。
Deno.test('process_successful_payment：被閘門擋下的付款又逾時（57014）→ 仍留一則 error、自癒不補', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  const rollback = new Error('S1Q9b rollback');
  try {
    // 續約者（已有推薦碼）：沒有「推薦碼未建立」那則兜底。
    const { referrer, payer, trade: first } = await referredPayer(client, sql, ids, 'S1Q9b');
    await sql`select public.process_successful_payment(${payer}::uuid, ${first}, ${first},
                '{"Status":"SUCCESS"}'::jsonb)`;
    const top = await createTestUser(client, { name: 'S1Q9b 新上層' });
    ids.push(top.id);
    const trade = `S1${crypto.randomUUID().replaceAll('-', '').slice(0, 18).toUpperCase()}`;
    await sql`insert into public.payment_orders
                (user_id, amount, status, payment_method, transaction_id, renewal_mode)
              values (${payer}::uuid, 1200, 'pending', 'payuni', ${trade}, 'extend')`;
    const payTime = new Date(Date.now() - 2 * 60_000 + 8 * 3600_000).toISOString()
      .slice(0, 19).replace('T', ' ');
    // 付款時點之後，推薦人才換上層（changed_after／referrer_mismatch 都會被擋）。
    await sql`update public.profiles set referred_by_user_id = ${top.id}::uuid
              where id = ${referrer}::uuid`;

    await sql.begin(async (t) => {
      const tx = t as unknown as Sql;
      const gated = async () => {
        const [{ n }] = await tx`select count(*)::int as n from public.system_alerts
          where context->>'kind' = 'reward_gated' and context->>'trade_no' = ${trade}`;
        return n as number;
      };
      const rewards = async () => {
        const [{ n }] = await tx`select count(*)::int as n from public.reward_transactions rt
          join public.subscriptions s on s.id = rt.subscription_id
          where s.payment_transaction_id = ${trade}`;
        return n as number;
      };
      // 對照：沒逾時時會留閘門那則 error。
      await (tx as unknown as postgres.TransactionSql).savepoint(async () => {
        const r = await payUnderTimeout(tx, payer, trade, payTime);
        assertEquals(r.out?.success, true);
        assertEquals([await gated(), await rewards()], [1, 0], '前置：這筆會被閘門擋下');
        throw rollback;
      }).catch((e) => {
        if (e !== rollback) throw e;
      });

      // 閘門告警寫完之後（3d 任務計數）才睡。
      await sleepOnInsert(
        tx,
        'referral_pair_history',
        `new.referee_user_id = '${payer}'::uuid`,
      );
      const r = await payUnderTimeout(tx, payer, trade, payTime);
      assertEquals(r.out?.success, true, `付款照完成（${r.code}）`);
      assertEquals(await gated(), 0, '閘門那則隨第 3 段回滾');
      await tx`drop trigger s1_sleep on public.referral_pair_history`;
      await tx`select public.repair_orphaned_payments(${payer}::uuid)`;
      assertEquals(await rewards(), 0, '自癒用同一閘門，不補');
      const alerts = await sideEffectAlerts(tx, trade);
      assertEquals(alerts.map((a) => [a.severity, a.message]), [
        ['error', timeoutMessage(trade)],
      ]);
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

Deno.test('process_successful_payment：停權付款告警逾時（57014）→ 付款照完成', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  const rollback = new Error('S1Q1b rollback');
  try {
    const { payer, trade } = await referredPayer(client, sql, ids, 'S1Q1b');
    await sql.begin(async (t) => {
      const tx = t as unknown as Sql;
      await tx`update public.profiles set suspended_at = now() where id = ${payer}::uuid`;
      await sleepOnInsert(tx, 'system_alerts', `new.source = 'payment_while_suspended'`);
      const r = await payUnderTimeout(tx, payer, trade);
      assertEquals(r.code, null, '告警逾時不得讓付款整筆擲錯');
      assertEquals(r.out?.success, true);
      const [o] =
        await tx`select status from public.payment_orders where transaction_id = ${trade}`;
      assertEquals(o.status, 'completed');
      const [{ rw }] = await tx`select count(*)::int as rw from public.reward_transactions
                                where referee_user_id = ${payer}::uuid and generation = 1`;
      assertEquals(rw, 1, '逾時前已完成的周邊（第 3 段）保留');
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});

/**
 * 第 4 段單一告警逾時：付款人已有一筆訂閱（expired＝已過期，讓該次付款不算重複付款），再付 mode 的第二筆。
 */
async function secondPaymentAlertTimeout(
  tag: string,
  source: string,
  mode: string | null,
  expired: boolean,
) {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  const rollback = new Error(`${tag} rollback`);
  try {
    const u = await createTestUser(client, { name: `${tag} 付款人` });
    ids.push(u.id);
    assertEquals((await payForUser(client, u.id)).error, null, '前置：第一筆付款');
    if (expired) {
      await sql`update public.subscriptions set end_date = now() - interval '10 days',
                  grace_period_end = now() - interval '10 days' where user_id = ${u.id}::uuid`;
    }
    const trade = `S1${crypto.randomUUID().replaceAll('-', '').slice(0, 18).toUpperCase()}`;
    await sql`insert into public.payment_orders
                (user_id, amount, status, payment_method, transaction_id, renewal_mode)
              values (${u.id}::uuid, 1200, 'pending', 'payuni', ${trade}, ${mode})`;
    await sql.begin(async (t) => {
      const tx = t as unknown as Sql;
      const alerts = async () =>
        (await tx`select source from public.system_alerts
                  where context->>'trade_no' = ${trade}`).map((a) => a.source);

      // 對照：不注入時只有這一則第 4 段告警，逾時才確定落在受測的 handler。
      await (tx as unknown as postgres.TransactionSql).savepoint(async (sp) => {
        await sp`select public.process_successful_payment(${u.id}::uuid, ${trade}, ${trade},
                   '{"Status":"SUCCESS"}'::jsonb)`;
        assertEquals(await alerts(), [source], '前置：這筆付款只觸發受測告警');
        throw rollback;
      }).catch((e) => {
        if (e !== rollback) throw e;
      });

      await sleepOnInsert(tx, 'system_alerts', `new.source = '${source}'`);
      const r = await payUnderTimeout(tx, u.id, trade);
      assertEquals(r.code, null, '告警逾時不得讓付款整筆擲錯');
      assertEquals(r.out?.success, true);
      const [o] =
        await tx`select status from public.payment_orders where transaction_id = ${trade}`;
      assertEquals(o.status, 'completed');
      const [{ n }] = await tx`select count(*)::int as n from public.subscriptions
                               where user_id = ${u.id}::uuid`;
      assertEquals(n, 2, '第二筆訂閱照建立');
      assertEquals(await alerts(), [], '前置：注入生效、告警確實沒寫進去');
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
}

Deno.test('process_successful_payment：重複付款告警逾時（57014）→ 付款照完成', () =>
  secondPaymentAlertTimeout('S1Q1d', 'duplicate_payment', 'extend', false));

Deno.test('process_successful_payment：無續費模式告警逾時（57014）→ 付款照完成', () =>
  secondPaymentAlertTimeout('S1Q1e', 'renewal_without_mode', null, true));

// ------------------------------------------------------------
// 3. claim_referral_king_reward 的 57014：刻意不接（W10-12）——整筆回滾、會員可重試，不錯發、不半寫。
// ------------------------------------------------------------

Deno.test('claim_referral_king_reward：發獎逾時（57014）→ 整筆回滾、credit 仍未領、效期不變', async () => {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  const ids: string[] = [];
  const rollback = new Error('S1Q1c rollback');
  try {
    const { payer, trade } = await referredPayer(client, sql, ids, 'S1Q1c');
    const [{ out }] = await sql`select public.process_successful_payment(${payer}::uuid, ${trade},
                                  ${trade}, '{"Status":"SUCCESS"}'::jsonb) as out`;
    assertEquals(out.success, true, '前置：付款人開通');
    const [{ id: claimId }] = await sql`
      insert into public.referral_king_rewards (user_id, month_key, round_ordinal, status, granted_at)
      values (${payer}::uuid, '2099-01', 1, 'unclaimed', now()) returning id`;
    const [{ e: endBefore }] = await sql`select max(end_date)::text as e from public.subscriptions
                                         where user_id = ${payer}::uuid`;
    await sql.begin(async (t) => {
      const tx = t as unknown as Sql;
      await sleepOnInsert(
        tx,
        'reward_transactions',
        `new.referee_user_id = '${payer}'::uuid and new.source_claim_id is not null`,
      );
      const code = await (tx as unknown as postgres.TransactionSql).savepoint(async (sp) => {
        await sp`set local statement_timeout = '500ms'`;
        await sp`select public.claim_referral_king_reward(${payer}::uuid, ${claimId}::uuid)`;
      }).then(() => null, (e) => (e as { code?: string }).code ?? '?');
      await tx`set local statement_timeout = 0`;
      assertEquals(code, '57014', '整筆擲錯給 Edge（回 500，會員重試）');
      const [k] =
        await tx`select status from public.referral_king_rewards where id = ${claimId}::uuid`;
      assertEquals(k.status, 'unclaimed', 'credit 不得半寫成已領');
      const [{ e }] = await tx`select max(end_date)::text as e from public.subscriptions
                               where user_id = ${payer}::uuid`;
      assertEquals(e, endBefore, '效期延展一併回滾');
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
    await deleteTestUsers(client, ids);
  }
});
