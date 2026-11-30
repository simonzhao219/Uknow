import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { selectAllPages, selectInChunks } from './paging.ts';

// 模擬 PostgREST：每次回應最多 maxRows 列（無視 range 要求的上界）
function fakeTable(total: number, maxRows = 1000) {
  const rows = Array.from({ length: total }, (_, i) => ({ id: i }));
  return (from: number, to: number) =>
    Promise.resolve({
      data: rows.slice(from, Math.min(to, from + maxRows - 1) + 1),
      count: total,
      error: null,
    });
}

Deno.test('selectAllPages：2500 列 → 全部取回不截斷', async () => {
  const out = await selectAllPages(fakeTable(2500), 't');
  assertEquals(out.length, 2500);
  assertEquals(out[2499].id, 2499);
});

Deno.test('selectAllPages：恰好 1000 列 → 不多打也不漏', async () => {
  assertEquals((await selectAllPages(fakeTable(1000), 't')).length, 1000);
});

Deno.test('selectAllPages：空表 → 空陣列', async () => {
  assertEquals(await selectAllPages(fakeTable(0), 't'), []);
});

Deno.test('selectAllPages：伺服器 max_rows 小於頁大小 → 仍補齊', async () => {
  assertEquals((await selectAllPages(fakeTable(1300, 500), 't')).length, 1300);
});

Deno.test('selectAllPages：count 與實取不符 → 擲錯而非少算', async () => {
  const broken = () => Promise.resolve({ data: [], count: 5, error: null });
  await assertRejects(() => selectAllPages(broken, 'profiles'), Error, 'profiles 分頁中斷');
});

Deno.test('selectAllPages：查詢 error → 擲出並帶表名', async () => {
  const failing = () => Promise.resolve({ data: null, count: null, error: { message: 'boom' } });
  await assertRejects(() => selectAllPages(failing, 'listings'), Error, 'listings 查詢失敗: boom');
});

Deno.test('selectAllPages：缺 count → 擲錯而非猜測是否到底', async () => {
  const noCount = () => Promise.resolve({ data: [{ id: 1 }], count: null, error: null });
  await assertRejects(() => selectAllPages(noCount, 'profiles'), Error, 'profiles 缺少 count');
});

// 假 client：.in() 命中的列每塊 1200 列、max_rows 1000，驗證 selectInChunks 不截斷
Deno.test('selectInChunks：單塊命中超過 1000 列 → 全部取回且跨塊合併', async () => {
  const perChunk = 1200;
  const client = {
    from: () => {
      const q: any = {
        select: () => q,
        in: () => q,
        order: () => q,
        range: (from: number, to: number) => {
          const total = perChunk;
          const end = Math.min(to, from + 999, total - 1);
          const data = Array.from(
            { length: Math.max(0, end - from + 1) },
            (_, i) => ({ n: from + i }),
          );
          return Promise.resolve({ data: from < total ? data : [], count: total, error: null });
        },
      };
      return q;
    },
  };
  const ids = Array.from({ length: 200 }, (_, i) => `id${i}`); // 兩塊（150 + 50）
  const out = await selectInChunks(client, 'referral_edges', 'a', 'b', ids, ['a']);
  assertEquals(out.length, perChunk * 2);
});
