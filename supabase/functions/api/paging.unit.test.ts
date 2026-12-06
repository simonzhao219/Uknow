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

// 模擬分頁期間在第一頁之前插入一列：後續頁起點前移，上一頁最後一列重複出現
Deno.test('selectAllPages：分頁期間插入造成重複列 → 以 keyOf 去重、不漏尾列', async () => {
  const total = 1500;
  const initial = Array.from({ length: total }, (_, i) => ({ id: i * 2 + 1 }));
  let calls = 0;
  const fetchPage = (from: number, to: number) => {
    calls++;
    // 第一頁取完後，在最前面插入一列（id 0）
    const table = calls === 1 ? initial : [{ id: 0 }, ...initial];
    return Promise.resolve({
      data: table.slice(from, to + 1),
      count: table.length,
      error: null,
    });
  };
  const out = await selectAllPages(fetchPage, 't', (r: { id: number }) => r.id);
  const ids = out.map((r) => r.id);
  assertEquals(new Set(ids).size, ids.length, '不得有重複列');
  assertEquals(ids.length, total, '原有 1500 列都要在（新插入的那列屬於分頁後的變動）');
});

Deno.test('selectAllPages：不給 keyOf → 維持原行為（不去重）', async () => {
  const dup = [{ id: 1 }, { id: 1 }];
  const out = await selectAllPages(
    () => Promise.resolve({ data: dup, count: 2, error: null }),
    't',
  );
  assertEquals(out.length, 2);
});

Deno.test('selectAllPages：鍵為 null 的列不去重', async () => {
  const rows = [{ id: null }, { id: null }];
  const out = await selectAllPages(
    () => Promise.resolve({ data: rows, count: 2, error: null }),
    't',
    (r: { id: null }) => r.id,
  );
  assertEquals(out.length, 2);
});
