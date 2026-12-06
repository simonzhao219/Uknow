import { describe, expect, it, vi } from 'vitest';
import { fetchAllListings } from './fetchAllListings';

const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i }));

describe('fetchAllListings', () => {
  it('第一次不足 1000 列時，只打一趟且不分頁', async () => {
    const fetchPage = vi.fn();
    const out = await fetchAllListings(async () => ({ data: rowsOf(16), error: null }), fetchPage);
    expect(out).toHaveLength(16);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('第一次剛好 1000 列時，分頁補齊到 2500 列不截斷', async () => {
    const all = rowsOf(2500);
    const out = await fetchAllListings(
      async () => ({ data: all.slice(0, 1000), error: null }),
      async (from, to) => ({ data: all.slice(from, to + 1), error: null }),
    );
    expect(out).toHaveLength(2500);
  });

  it('第一次請求失敗時，擲出錯誤而非回空陣列', async () => {
    await expect(
      fetchAllListings(async () => ({ data: null, error: new Error('x') }), vi.fn()),
    ).rejects.toThrow('x');
  });

  it('分頁中途失敗時，擲出錯誤而非回截斷結果', async () => {
    await expect(
      fetchAllListings(
        async () => ({ data: rowsOf(1000), error: null }),
        async () => ({ data: null, error: new Error('page') }),
      ),
    ).rejects.toThrow('page');
  });

  it('分頁間新刊登把末列推到下一頁時，依 id 去重不重複回傳', async () => {
    const out = await fetchAllListings(
      async () => ({ data: rowsOf(1000), error: null }),
      async () => ({ data: [{ id: 999 }, { id: 1000 }], error: null }),
    );
    expect(out.map((r) => r.id).filter((id) => id === 999)).toHaveLength(1);
    expect(out).toHaveLength(1001);
  });

  it('max_rows 低於 1000（首請求 500 列、count 800）時，以 count 對帳並從 500 接著補到 800', async () => {
    const all = rowsOf(800);
    const fetchPage = vi.fn(async (from: number) => ({
      data: all.slice(from, from + 500),
      error: null,
    }));
    const out = await fetchAllListings(
      async () => ({ data: all.slice(0, 500), error: null, count: 800 }),
      fetchPage,
    );
    expect(out).toHaveLength(800);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(500, 1499);
  });

  it('剛好 1000 列且 count 為 1000 時，不再發任何分頁請求', async () => {
    const fetchPage = vi.fn();
    const out = await fetchAllListings(
      async () => ({ data: rowsOf(1000), error: null, count: 1000 }),
      fetchPage,
    );
    expect(out).toHaveLength(1000);
    expect(fetchPage).not.toHaveBeenCalled();
  });
});
