// PostgREST 的 max_rows（hosted 預設 1000）會把超出的列靜默截掉——回 200、少資料。
// 需要「全部列」的查詢一律走 selectAllPages：分頁迴圈 + count: 'exact' 對帳，
// 對不上就擲出，絕不靜默少算（規格書 §7.2／§7.3「不得靠截斷」）。

export const PAGE_SIZE = 1000;

type PageResult<T> = {
  data: T[] | null;
  count: number | null;
  error: { message: string } | null;
};

// fetchPage 必須帶 `{ count: 'exact' }` 與「全序」排序（含唯一欄位），
// 否則分頁之間會重複或漏列。
export async function selectAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  label: string,
): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const { data, count, error } = await fetchPage(out.length, out.length + PAGE_SIZE - 1);
    if (error) throw new Error(`${label} 查詢失敗: ${error.message}`);
    const rows = data ?? [];
    out.push(...rows);
    if (count === null || count === undefined) {
      // 呼叫端契約要求帶 { count: 'exact' }：沒有 count 就無法對帳，寧可擲出也不猜
      throw new Error(
        `${label} 缺少 count，無法確認是否被 max_rows 截斷（查詢要帶 count: 'exact'）`,
      );
    }
    if (out.length >= count) return out;
    if (rows.length === 0) {
      throw new Error(`${label} 分頁中斷：預期 ${count} 列、只取得 ${out.length} 列`);
    }
  }
}

// .in() 分批：PostgREST 的 .in() 走 URL query，上千個 UUID 會爆 URL 長度上限，
// 一律切塊撈再合併。查詢失敗擲出，
// 由各 handler 統一回 500——先前「錯誤靜默轉空樹」會讓使用者誤以為沒有下線。
export const IN_CHUNK = 150;
// order：全序排序欄位（分頁需要穩定順序；最後一個須唯一）。每塊再走 selectAllPages——
// 單塊結果也可能超過 PostgREST max_rows（一塊 150 位上線 × 每人多位下線）。
export async function selectInChunks(
  client: any,
  table: string,
  columns: string,
  col: string,
  ids: string[],
  order: string[],
): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    out.push(
      ...await selectAllPages<any>((from, to) => {
        let q = client.from(table).select(columns, { count: 'exact' }).in(col, chunk);
        for (const o of order) q = q.order(o, { ascending: true });
        return q.range(from, to);
      }, table),
    );
  }
  return out;
}
