// ============================================================
// 重複建單告警（source=checkout_repeated_no_result）：同一會員 30 分鐘內第 3 次建單、
// 且這些單都沒有付款結果 → 一則 error（推 LINE）。同一人同一台灣日只一則，標處理後同日也不再推。
// 之後任一條路徑付款完成（Edge notify、DB 自癒）→ resolve_order_open_alerts 自動標處理。
// 告警這一段任何失敗或變慢都不得影響 /payuni/prepare。
// ============================================================
import { assert, assertEquals } from 'jsr:@std/assert@1';
import postgres from 'npm:postgres@3';
import { encryptPayUni, generatePayUniHash } from './crypto.ts';
import {
  adminClient,
  createTestUser,
  deleteTestUsers,
  ensureEdgeFunctionEnv,
  getUserAccessToken,
  withRestTableFailure,
} from './test-helpers.ts';

const KEY = '0123456789abcdef0123456789abcdef';
const IV = '0123456789ab';
const DB_URL = Deno.env.get('SUPABASE_DB_URL') ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

ensureEdgeFunctionEnv();
Deno.env.set('PAYUNI_MER_ID', 'TESTMER');
Deno.env.set('PAYUNI_HASH_KEY', KEY);
Deno.env.set('PAYUNI_HASH_IV', IV);
Deno.env.set('PAYUNI_SANDBOX', 'false');
Deno.env.set('FRONTEND_URL', 'https://frontend.test');

const { app, generateTradeNo } = await import('./index.ts');
const SOURCE = 'checkout_repeated_no_result';

type Sql = postgres.Sql;
type Ctx = { client: ReturnType<typeof adminClient>; sql: Sql; userId: string; token: string };
type AlertRow = {
  severity: string;
  message: string;
  open: boolean;
  context: Record<string, unknown>;
};

async function withMember(name: string, run: (ctx: Ctx) => Promise<void>) {
  const client = adminClient();
  const sql = postgres(DB_URL, { max: 1 });
  const user = await createTestUser(client, { name });
  try {
    await run({
      client,
      sql,
      userId: user.id,
      token: await getUserAccessToken(client, user.email),
    });
  } finally {
    await sql`delete from public.system_alerts
              where source = ${SOURCE} and context->>'user_id' = ${user.id}`;
    await sql.end();
    await deleteTestUsers(client, [user.id]);
  }
}

async function prepare(ctx: Ctx): Promise<string> {
  const res = await app.request('/api/payuni/prepare', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.token}` },
  });
  const body = await res.json();
  assertEquals(res.status, 200, JSON.stringify(body));
  return body.data.tradeNo;
}

/** 直接塞一筆舊單：ago 是 Postgres interval 字串。 */
async function seedOrder(ctx: Ctx, status: string, ago: string, response: unknown = null) {
  await ctx.sql`insert into public.payment_orders
      (user_id, amount, status, payment_method, transaction_id, payuni_response, created_at)
    values (${ctx.userId}, 1200, ${status}, 'payuni', ${generateTradeNo()},
      ${response === null ? null : ctx.sql.json(response as postgres.JSONValue)},
      now() - ${ago}::interval)`;
}

async function alertsOf({ sql, userId }: Ctx): Promise<AlertRow[]> {
  return [
    ...await sql`select severity, message, context, resolved_at is null as open
      from public.system_alerts
      where source = ${SOURCE} and context->>'user_id' = ${userId} order by created_at`,
  ] as unknown as AlertRow[];
}

Deno.test('重複建單告警：第 3 次建單才寫一則 error，第 4 次不再寫', async () => {
  await withMember('Repeat Third', async (ctx) => {
    await prepare(ctx);
    await prepare(ctx);
    assertEquals(await alertsOf(ctx), []);
    const third = await prepare(ctx);
    const [alert, ...rest] = await alertsOf(ctx);
    assertEquals(rest, []);
    assertEquals(alert?.severity, 'error');
    // LINE 只推前 60 字：業主要看得到是哪張單、幾次、該做什麼、看手冊哪一節。
    const head = alert.message.slice(0, 60);
    for (const part of [third.slice(-6), '3 次', '請開 Claude 處理', '〈會員說付款頁打不開〉']) {
      assert(head.includes(part), `前 60 字缺「${part}」：${head}`);
    }
    await prepare(ctx);
    assertEquals((await alertsOf(ctx)).length, 1);
  });
});

Deno.test('重複建單告警：expired 計入；failed、已有付款回應、超過 30 分鐘的單不計', async () => {
  await withMember('Repeat Filter', async (ctx) => {
    await seedOrder(ctx, 'failed', '5 minutes', { Status: 'FAIL' });
    await seedOrder(ctx, 'failed', '4 minutes');
    await seedOrder(ctx, 'expired', '3 minutes', { Status: 'UNKNOWN' });
    await seedOrder(ctx, 'pending', '31 minutes');
    await prepare(ctx);
    await prepare(ctx);
    assertEquals(await alertsOf(ctx), []);
    await seedOrder(ctx, 'expired', '2 minutes');
    await prepare(ctx);
    assertEquals((await alertsOf(ctx)).length, 1);
  });
});

Deno.test('重複建單告警：標處理後同一台灣日不再寫，隔日再發生就另寫一則', async () => {
  await withMember('Repeat Resolved', async (ctx) => {
    for (let i = 0; i < 3; i++) await prepare(ctx);
    await ctx.sql`update public.system_alerts set resolved_at = now()
      where source = ${SOURCE} and context->>'user_id' = ${ctx.userId}`;
    await prepare(ctx);
    assertEquals((await alertsOf(ctx)).map((a) => a.open), [false]);

    await ctx.sql`update public.system_alerts
      set context = context || '{"tw_day":"2020-01-01"}'::jsonb
      where source = ${SOURCE} and context->>'user_id' = ${ctx.userId}`;
    await prepare(ctx);
    assertEquals((await alertsOf(ctx)).length, 2);
  });
});

Deno.test('重複建單告警：去重查詢出錯 → 照寫，不漏告警', async () => {
  await withMember('Repeat Dedupe Fail', async (ctx) => {
    for (let i = 0; i < 3; i++) await prepare(ctx);
    assertEquals((await alertsOf(ctx)).length, 1);
    await withRestTableFailure(['system_alerts'], () => prepare(ctx), ['GET']);
    assertEquals((await alertsOf(ctx)).length, 2);
  });
});

Deno.test('重複建單告警：告警寫入或計數查詢失敗 → prepare 仍成功並留 console.error', async () => {
  await withMember('Repeat Write Fail', async (ctx) => {
    await prepare(ctx);
    await prepare(ctx);
    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args.map(String).join(' '));
    try {
      await withRestTableFailure(['system_alerts'], () => prepare(ctx));
      assert(errors.some((e) => e.includes(SOURCE)), `寫入失敗沒留 log：${JSON.stringify(errors)}`);
      errors.length = 0;
      await withRestTableFailure(['payment_orders'], () => prepare(ctx));
      assert(errors.some((e) => e.includes(SOURCE)), `計數失敗沒留 log：${JSON.stringify(errors)}`);
    } finally {
      console.error = original;
    }
    assertEquals(await alertsOf(ctx), []);
  });
});

Deno.test('重複建單告警：告警查詢一直不回應 → prepare 在時限內照常成功', async () => {
  await withMember('Repeat Hang', async (ctx) => {
    await prepare(ctx);
    await prepare(ctx);
    const original = globalThis.fetch;
    let hung = 0;
    globalThis.fetch = ((input: Request | URL | string, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes('/rest/v1/system_alerts')) return original(input, init);
      hung++;
      // 永不回應，只在呼叫端取消時結束。
      return new Promise((_, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    }) as typeof fetch;
    const started = Date.now();
    try {
      await prepare(ctx);
    } finally {
      globalThis.fetch = original;
    }
    assert(hung > 0, '前置：第 3 次建單確實走到告警查詢');
    assert(Date.now() - started < 5000, `prepare 被告警拖住 ${Date.now() - started}ms`);
  });
});

Deno.test('重複建單告警：只有去重查詢卡住 → 告警仍寫入，prepare 不被拖住', async () => {
  await withMember('Repeat Dedupe Hang', async (ctx) => {
    await prepare(ctx);
    await prepare(ctx);
    const original = globalThis.fetch;
    let hung = 0;
    globalThis.fetch = ((input: Request | URL | string, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (!url.includes('/rest/v1/system_alerts') || method !== 'GET') return original(input, init);
      hung++;
      return new Promise((_, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    }) as typeof fetch;
    const started = Date.now();
    try {
      await prepare(ctx);
    } finally {
      globalThis.fetch = original;
    }
    assert(hung > 0, '前置：第 3 次建單確實走到去重查詢');
    assert(Date.now() - started < 5000, `prepare 被告警拖住 ${Date.now() - started}ms`);
    assertEquals((await alertsOf(ctx)).length, 1);
  });
});

Deno.test('重複建單告警：付款完成後自動標處理（notify 與 DB 自癒兩條路），別人的不動', async () => {
  await withMember('Repeat Other', async (other) => {
    for (let i = 0; i < 3; i++) await prepare(other);

    await withMember('Repeat Paid Notify', async (ctx) => {
      let trade = '';
      for (let i = 0; i < 3; i++) trade = await prepare(ctx);
      const info = await encryptPayUni(
        { Status: 'SUCCESS', MerTradeNo: trade, TradeNo: `PU${trade}`, TradeAmt: '1200' },
        KEY,
        IV,
      );
      const form = new FormData();
      form.set('EncryptInfo', info);
      form.set('HashInfo', await generatePayUniHash(info, KEY, IV));
      const res = await app.request('/api/webhooks/payuni/notify', { method: 'POST', body: form });
      assertEquals((await res.json()).Status, 'SUCCESS');
      assertEquals((await alertsOf(ctx)).map((a) => a.open), [false]);
    });

    await withMember('Repeat Paid Heal', async (ctx) => {
      let trade = '';
      for (let i = 0; i < 3; i++) trade = await prepare(ctx);
      const [order] = await ctx.sql`update public.payment_orders
        set payuni_response = ${
        ctx.sql.json({ Status: 'SUCCESS', MerTradeNo: trade, TradeAmt: '1200' })
      } where transaction_id = ${trade} returning id`;
      const [r] = await ctx.sql`
        select public.complete_paid_pending_order(${order.id}::uuid) as r`;
      assertEquals(r.r.outcome, 'completed');
      assertEquals((await alertsOf(ctx)).map((a) => a.open), [false]);
    });

    assertEquals((await alertsOf(other)).map((a) => a.open), [true]);
  });
});

Deno.test('重複建單告警：早已開通的舊單又收到通知 → 不得關掉之後才發生的告警', async () => {
  await withMember('Repeat Stale Notify', async (ctx) => {
    const paid = await prepare(ctx);
    const [order] = await ctx.sql`update public.payment_orders
      set payuni_response = ${
      ctx.sql.json({ Status: 'SUCCESS', MerTradeNo: paid, TradeAmt: '1200' })
    } where transaction_id = ${paid} returning id`;
    await ctx.sql`select public.complete_paid_pending_order(${order.id}::uuid)`;
    await ctx.sql`insert into public.system_alerts (source, severity, message, context)
      values (${SOURCE}, 'error', '開通之後才發生', ${ctx.sql.json({ user_id: ctx.userId })})`;
    await ctx.sql`select public.resolve_order_open_alerts(${order.id}::uuid)`;
    assertEquals((await alertsOf(ctx)).map((a) => a.open), [true]);
  });
});
