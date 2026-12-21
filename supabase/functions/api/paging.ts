// PostgREST 的 max_rows（hosted 預設 1000）會把超出的列靜默截掉——回 200、少資料。
// 需要「全部列」的查詢一律走 selectAllPages：分頁迴圈 + count: 'exact' 對帳
// （規格書 §7.2／§7.3「不得靠截斷」）。
// 保證範圍（實話）：擋得住 max_rows 截斷；帶 keyOf 時，分頁期間「插入」造成的重複列
// 只回傳一次。擋不住分頁期間的「刪除」——刪除會讓後續列前移、漏掉一列，且
// 重新取得的 count 同步變小，對帳看不出。要真正一致需 keyset 分頁或單一 RPC 回 JSON。

export const PAGE_SIZE = 1000;

type PageResult<T> = {
  data: T[] | null;
  count: number | null;
  error: { message: string } | null;
};

// fetchPage 必須帶 `{ count: 'exact' }` 與「全序」排序（含唯一欄位），
// 否則分頁之間會重複或漏列。
// keyOf：回傳列的唯一鍵（與排序的唯一欄位同一個）；給了就以它去重。
// 鍵為 null/undefined 的列不去重（無法判斷，寧可保留）。
// offset 以「原始取回列數」計，不是去重後的列數——否則去重會讓下一頁起點錯位。
export async function selectAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  label: string,
  keyOf?: (row: T) => unknown,
): Promise<T[]> {
  const out: T[] = [];
  const seen = new Set<unknown>();
  let fetched = 0;
  for (;;) {
    const { data, count, error } = await fetchPage(fetched, fetched + PAGE_SIZE - 1);
    if (error) throw new Error(`${label} 查詢失敗: ${error.message}`);
    const rows = data ?? [];
    fetched += rows.length;
    for (const row of rows) {
      const key = keyOf ? keyOf(row) : undefined;
      if (key !== undefined && key !== null) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      out.push(row);
    }
    if (count === null || count === undefined) {
      // 呼叫端契約要求帶 { count: 'exact' }：沒有 count 就無法對帳，寧可擲出也不猜
      throw new Error(
        `${label} 缺少 count，無法確認是否被 max_rows 截斷（查詢要帶 count: 'exact'）`,
      );
    }
    if (fetched >= count) return out;
    if (rows.length === 0) {
      throw new Error(`${label} 分頁中斷：預期 ${count} 列、只取得 ${fetched} 列`);
    }
  }
}

// .in() 分批：PostgREST 的 .in() 走 URL query，上千個 UUID 會爆 URL 長度上限，
// 一律切塊撈再合併。查詢失敗擲出，
// 由各 handler 統一回 500——先前「錯誤靜默轉空樹」會讓使用者誤以為沒有推薦的會員。
export const IN_CHUNK = 150;
// 契約：order 的最後一欄必須「唯一」且「包含在 columns 裡」——它同時是去重鍵。
// 不唯一會把合法的列當重複而靜默丟掉；不在 columns 裡則鍵為 undefined、等於不去重。
// order：全序排序欄位（分頁需要穩定順序；最後一個須唯一）。每塊再走 selectAllPages——
// 單塊結果也可能超過 PostgREST max_rows（一塊 150 位推薦人 × 每人多位被推薦會員）。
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
      ...await selectAllPages<any>(
        (from, to) => {
          let q = client.from(table).select(columns, { count: 'exact' }).in(col, chunk);
          for (const o of order) q = q.order(o, { ascending: true });
          return q.range(from, to);
        },
        table,
        (r: any) => r?.[order[order.length - 1]],
      ),
    );
  }
  return out;
}
