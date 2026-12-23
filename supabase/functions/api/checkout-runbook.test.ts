// ============================================================
// 手冊〈會員說付款頁打不開〉（supabase/README.md）的契約：
//   1. LINE 告警指向的小節標題存在——標題改字而告警沒跟著改，業主會被指到不存在的地方。
//   2. 手冊裡那段判讀 SQL 直接拿來跑，四種情況的判讀要對。測的是文件本身，不是副本。
// ============================================================
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import postgres from 'npm:postgres@3';
import {
  adminClient,
  createTestUser,
  deleteTestUsers,
  ensureEdgeFunctionEnv,
} from './test-helpers.ts';

ensureEdgeFunctionEnv();
const { generateTradeNo } = await import('./index.ts');

const DB_URL = Deno.env.get('SUPABASE_DB_URL') ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const README = await Deno.readTextFile(new URL('../../README.md', import.meta.url));
const ALERT_CODE = await Deno.readTextFile(new URL('./checkout-events.ts', import.meta.url));
const TITLE = '會員說付款頁打不開';

/** 小節全文（到下一個「## 」為止）；沒有就是空字串。 */
function section(title: string): string {
  const start = README.indexOf(`\n## ${title}\n`);
  if (start < 0) return '';
  const end = README.indexOf('\n## ', start + 1);
  return README.slice(start, end < 0 ? undefined : end);
}

/** 判讀 SQL：小節裡唯一用到事件表的那段 sql。 */
function verdictSql(tradeNo: string): string {
  const blocks = [...section(TITLE).matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1])
    .filter((sql) => sql.includes('payment_checkout_events'));
  assertEquals(blocks.length, 1, '手冊要有一段（且只有一段）用到事件表的判讀 SQL');
  assertStringIncludes(blocks[0], '<單號>');
  return blocks[0].replaceAll('<單號>', tradeNo);
}

/** 事件相對建單時間的秒數。 */
type Events = Partial<Record<'submit' | 'leave' | 'back', number>>;

async function verdictOf(events: Events, opts: { reorderedAfterMin?: number } = {}) {
  const client = adminClient();
  const user = await createTestUser(client, { name: 'Checkout Runbook' });
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const at = Date.now() - 60 * 60_000;
    const seed = async (createdAt: number) => {
      const tradeNo = generateTradeNo();
      const { data, error } = await client.from('payment_orders').insert({
        user_id: user.id,
        amount: 1200,
        status: 'pending',
        payment_method: 'payuni',
        transaction_id: tradeNo,
        created_at: new Date(createdAt).toISOString(),
      }).select('id').single();
      if (error) throw new Error(`seed order failed: ${error.message}`);
      return { id: data.id as string, tradeNo };
    };
    const order = await seed(at);
    if (opts.reorderedAfterMin) await seed(at + opts.reorderedAfterMin * 60_000);
    const rows = Object.entries(events).map(([step, seconds]) => ({
      order_id: order.id,
      step,
      created_at: new Date(at + seconds * 1000).toISOString(),
    }));
    if (rows.length) {
      const { error } = await client.from('payment_checkout_events').insert(rows);
      if (error) throw new Error(`seed events failed: ${error.message}`);
    }
    const result = await sql.unsafe(verdictSql(order.tradeNo));
    const mine = result.find((r) => r['單號'] === order.tradeNo);
    assert(mine, '結果要有這張單');
    return { verdict: String(mine['判讀']), rowCount: result.length };
  } finally {
    await sql.end();
    await deleteTestUsers(client, [user.id]);
  }
}

Deno.test('付款告警指向的手冊小節，標題存在', () => {
  const cited = [...ALERT_CODE.matchAll(/見〈([^〉]+)〉（supabase\/README）/g)].map((m) => m[1]);
  assertEquals(cited, [TITLE]);
  assert(section(TITLE) !== '', `README 缺「## ${TITLE}」`);
});

Deno.test('判讀 SQL：沒有任何事件 → 無法判斷', async () => {
  assertStringIncludes((await verdictOf({})).verdict, '無法判斷');
});

Deno.test('判讀 SQL：只有 submit → 多半卡在開啟統一金流頁', async () => {
  assertStringIncludes((await verdictOf({ submit: 1 })).verdict, '多半卡在開啟統一金流頁');
});

Deno.test('判讀 SQL：submit 後 10 秒內 leave、沒回來 → 多半已到統一金流頁', async () => {
  assertStringIncludes((await verdictOf({ submit: 1, leave: 4 })).verdict, '多半已到統一金流頁');
});

Deno.test('判讀 SQL：leave 太晚、有 back、或又建新單 → 無法區分', async () => {
  assertStringIncludes((await verdictOf({ submit: 1, leave: 30 })).verdict, '無法區分');
  assertStringIncludes((await verdictOf({ submit: 1, leave: 4, back: 60 })).verdict, '無法區分');
  const reordered = await verdictOf({ submit: 1, leave: 4 }, { reorderedAfterMin: 3 });
  assertStringIncludes(reordered.verdict, '無法區分');
  assertEquals(reordered.rowCount, 2, '同一會員前後 24 小時內的單要一起列出');
});
