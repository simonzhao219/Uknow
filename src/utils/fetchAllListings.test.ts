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
});
