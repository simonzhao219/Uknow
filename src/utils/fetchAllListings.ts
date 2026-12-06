// 首頁全撈 public_listings：hosted PostgREST 的 max_rows 會把超出的列靜默截掉。
// 首請求帶 count: 'exact'，以總數對帳而不假設 1000：未收齊就從「已收到的列數」接著
// 分頁（不從 0 重抓）；收到的列依 id 去重（分頁間有新刊登會把上一頁末列推到下一頁）。
// 拿不到 count 時退回舊判斷（滿 1000 列才補頁）。fetchPage 的 order 要含唯一欄位 id。
const LISTINGS_PAGE_SIZE = 1000;

type Rows<T> = { data: T[] | null; error: unknown; count?: number | null };

export async function fetchAllListings<T extends { id?: unknown }>(
  fetchFirst: () => PromiseLike<Rows<T>>,
  fetchPage: (from: number, to: number) => PromiseLike<Rows<T>>,
): Promise<T[]> {
  const first = await fetchFirst();
  if (first.error) throw first.error;
  const rows = first.data ?? [];
  const total = typeof first.count === 'number' ? first.count : null;
  if (total === null ? rows.length < LISTINGS_PAGE_SIZE : rows.length >= total) return dedupe(rows);

  const all: T[] = [...rows];
  for (;;) {
    const page = await fetchPage(all.length, all.length + LISTINGS_PAGE_SIZE - 1);
    if (page.error) throw page.error;
    const got = page.data ?? [];
    all.push(...got);
    const done =
      total === null ? got.length < LISTINGS_PAGE_SIZE : got.length === 0 || all.length >= total;
    if (done) return dedupe(all);
  }
}

function dedupe<T extends { id?: unknown }>(rows: T[]): T[] {
  const seen = new Set<unknown>();
  return rows.filter((r) => {
    if (r.id === undefined) return true;
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}
