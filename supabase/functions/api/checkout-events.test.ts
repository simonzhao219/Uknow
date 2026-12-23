// ============================================================
// 付款頁事件：payment_checkout_events、POST /payuni/checkout-event、90 天清理。
//
// 端點不需登入（sendBeacon 帶不了 Authorization），所以防護全靠：單號格式、訂單存在且未滿 24 小時、
// 步驟白名單、body 上限、per-IP 限流；不論寫不寫都回 204，不透露單號是否存在。
// ============================================================
import { assert, assertEquals } from 'jsr:@std/assert@1';
import postgres from 'npm:postgres@3';
import {
  adminClient,
  createTestUser,
  deleteTestUsers,
  ensureEdgeFunctionEnv,
  withRestTableFailure,
} from './test-helpers.ts';

const DB_URL = Deno.env.get('SUPABASE_DB_URL') ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

ensureEdgeFunctionEnv();
Deno.env.set('PAYUNI_MER_ID', 'TESTMER');
Deno.env.set('PAYUNI_HASH_KEY', '0123456789abcdef0123456789abcdef');
Deno.env.set('PAYUNI_HASH_IV', '0123456789ab');
Deno.env.set('PAYUNI_SANDBOX', 'false');
Deno.env.set('FRONTEND_URL', 'https://frontend.test');

const { app, generateTradeNo } = await import('./index.ts');
const { CHECKOUT_EVENT_RATE_MAX } = await import('./checkout-events.ts');

type Client = ReturnType<typeof adminClient>;

function uniqueIp(): string {
  const b = crypto.getRandomValues(new Uint8Array(2));
  return `198.51.${b[0]}.${b[1]}`;
}

/** 照 sendBeacon 的樣子送：text/plain、沒有 Authorization。 */
async function beacon(
  body: unknown,
  opts: { ip?: string; ua?: string } = {},
): Promise<number> {
  const res = await app.request('/api/payuni/checkout-event', {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=UTF-8',
      'x-forwarded-for': opts.ip ?? uniqueIp(),
      'User-Agent': opts.ua ?? 'TestPhone/1.0',
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  assertEquals(await res.text(), '', '回應不得帶內容');
  return res.status;
}

async function seedOrder(client: Client, userId: string, ageHours = 0) {
  const tradeNo = generateTradeNo();
  const { data, error } = await client.from('payment_orders').insert({
    user_id: userId,
    amount: 1200,
    status: 'pending',
    payment_method: 'payuni',
    transaction_id: tradeNo,
    created_at: new Date(Date.now() - ageHours * 3600_000).toISOString(),
  }).select('id').single();
  if (error) throw new Error(`seedOrder failed: ${error.message}`);
  return { id: data.id as string, tradeNo };
}

async function eventsOf(client: Client, orderId: string) {
  const { data, error } = await client.from('payment_checkout_events')
    .select('step, user_agent').eq('order_id', orderId).order('id');
  if (error) throw new Error(`eventsOf failed: ${error.message}`);
  return data as { step: string; user_agent: string | null }[];
}

async function withUser(name: string, run: (client: Client, userId: string) => Promise<void>) {
  const client = adminClient();
  const user = await createTestUser(client, { name });
  try {
    await run(client, user.id);
  } finally {
    await deleteTestUsers(client, [user.id]);
  }
}

Deno.test('checkout-event：三個步驟都可寫、重送不重複、裝置字串截 300 字', async () => {
  await withUser('Checkout Steps', async (client, userId) => {
    const order = await seedOrder(client, userId);
    for (const step of ['submit', 'leave', 'back', 'submit']) {
      assertEquals(await beacon({ tradeNo: order.tradeNo, step }, { ua: 'U'.repeat(500) }), 204);
    }
    const rows = await eventsOf(client, order.id);
    assertEquals(rows.map((r) => r.step), ['submit', 'leave', 'back']);
    assertEquals(rows.map((r) => r.user_agent?.length), [300, 300, 300]);
  });
});

Deno.test('checkout-event：壞步驟、壞 JSON、過大 body、過期單 → 同樣 204 且不寫入', async () => {
  await withUser('Checkout Rejects', async (client, userId) => {
    const order = await seedOrder(client, userId);
    const old = await seedOrder(client, userId, 25);
    assertEquals(await beacon({ tradeNo: order.tradeNo, step: 'paid' }), 204);
    assertEquals(await beacon('not json'), 204);
    assertEquals(await beacon('null'), 204);
    assertEquals(
      await beacon({ tradeNo: order.tradeNo, step: 'submit', pad: 'x'.repeat(1100) }),
      204,
    );
    assertEquals(await beacon({ tradeNo: old.tradeNo, step: 'submit' }), 204);
    assertEquals(await eventsOf(client, order.id), []);
    assertEquals(await eventsOf(client, old.id), []);
    // 對照組：同一張單、合法內容就寫得進去（證明上面不是因為別的原因沒寫）。
    assertEquals(await beacon({ tradeNo: order.tradeNo, step: 'submit' }), 204);
    assertEquals((await eventsOf(client, order.id)).length, 1);
  });
});

Deno.test('checkout-event：單號格式錯或查無此單 → 204，格式錯不碰資料庫', async () => {
  assertEquals(await beacon({ tradeNo: generateTradeNo(), step: 'submit' }), 204);

  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((input: Request | URL | string, init?: RequestInit) => {
    calls++;
    return original(input, init);
  }) as typeof fetch;
  try {
    for (const tradeNo of ['', "x' or 1=1", 'A'.repeat(20), 123, null]) {
      assertEquals(await beacon({ tradeNo, step: 'submit' }), 204);
    }
    assertEquals(calls, 0, '格式不對就不該查資料庫');
    await beacon({ tradeNo: generateTradeNo(), step: 'submit' });
    assert(calls > 0, '對照組：格式正確會查資料庫');
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test('checkout-event：同一 IP 超過上限 → 204 但不寫入，其他 IP 照寫', async () => {
  await withUser('Checkout Limit', async (client, userId) => {
    const order = await seedOrder(client, userId);
    const ip = uniqueIp();
    const key = `checkout-event:${ip}`;
    const { error } = await client.from('rate_limits').upsert({
      key,
      window_start: new Date().toISOString(),
      count: CHECKOUT_EVENT_RATE_MAX,
    });
    assertEquals(error, null);
    try {
      assertEquals(await beacon({ tradeNo: order.tradeNo, step: 'submit' }, { ip }), 204);
      assertEquals(await eventsOf(client, order.id), []);
      assertEquals(await beacon({ tradeNo: order.tradeNo, step: 'submit' }), 204);
      assertEquals((await eventsOf(client, order.id)).length, 1);
    } finally {
      await client.from('rate_limits').delete().eq('key', key);
    }
  });
});

Deno.test('checkout-event：寫入失敗 → 仍 204，留 console.error', async () => {
  await withUser('Checkout Write Fail', async (client, userId) => {
    const order = await seedOrder(client, userId);
    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args.map(String).join(' '));
    try {
      const status = await withRestTableFailure(
        ['payment_checkout_events'],
        () => beacon({ tradeNo: order.tradeNo, step: 'submit' }),
      );
      assertEquals(status, 204);
    } finally {
      console.error = original;
    }
    assert(errors.some((e) => e.includes('checkout-event')), JSON.stringify(errors));
  });
});

Deno.test('payment_checkout_events 權限：anon／authenticated 讀寫都報錯，不是空集合', async () => {
  const sql = postgres(DB_URL, { max: 1 });
  try {
    for (const role of ['anon', 'authenticated']) {
      for (
        const stmt of [
          'select * from public.payment_checkout_events',
          `insert into public.payment_checkout_events (order_id, step)
             values (gen_random_uuid(), 'submit')`,
          'delete from public.payment_checkout_events',
          'select public.prune_payment_checkout_events()',
        ]
      ) {
        const code = await sql.begin(async (tx) => {
          await tx.unsafe(`set local role ${role}`);
          await tx.unsafe(stmt);
        }).then(() => 'no error', (e) => (e as { code?: string }).code);
        assertEquals(code, '42501', `${role}：${stmt}`);
      }
    }
    const [{ rls }] = await sql`select relrowsecurity as rls from pg_class
      where oid = to_regclass('public.payment_checkout_events')`;
    assertEquals(rls, true);
  } finally {
    await sql.end();
  }
});

Deno.test('prune_payment_checkout_events：只刪 90 天前的事件，每日排程存在', async () => {
  await withUser('Checkout Prune', async (client, userId) => {
    const order = await seedOrder(client, userId);
    const sql = postgres(DB_URL, { max: 1 });
    try {
      await sql`insert into public.payment_checkout_events (order_id, step, created_at) values
        (${order.id}, 'submit', now() - interval '91 days'),
        (${order.id}, 'leave', now() - interval '89 days')`;
      const { error } = await client.rpc('prune_payment_checkout_events');
      assertEquals(error, null);
      assertEquals((await eventsOf(client, order.id)).map((r) => r.step), ['leave']);
      const jobs = await sql`select command, active from cron.job
        where jobname = 'prune-payment-checkout-events'`;
      assertEquals([...jobs], [{
        command: 'select public.prune_payment_checkout_events()',
        active: true,
      }]);
    } finally {
      await sql.end();
    }
  });
});

Deno.test('payment_checkout_events：訂單刪除時事件一併刪除', async () => {
  await withUser('Checkout Cascade', async (client, userId) => {
    const order = await seedOrder(client, userId);
    await beacon({ tradeNo: order.tradeNo, step: 'submit' });
    assertEquals((await eventsOf(client, order.id)).length, 1);
    await client.from('payment_orders').delete().eq('id', order.id);
    assertEquals(await eventsOf(client, order.id), []);
  });
});

Deno.test('checkout-event：沒帶 Content-Length 的超大內容 → 超過上限就停止讀取，回 204', async () => {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      if (pulled > 200) controller.close();
      else controller.enqueue(new Uint8Array(1024).fill(120));
    },
    cancel() {
      cancelled = true;
    },
  });
  const res = await app.request('/api/payuni/checkout-event', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'x-forwarded-for': uniqueIp() },
    body,
  });
  assertEquals(res.status, 204);
  assertEquals(await res.text(), '');
  assert(cancelled, '超過上限要取消讀取');
  assert(pulled < 10, `讀了 ${pulled} 段才停`);
});
