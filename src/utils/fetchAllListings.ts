// 首頁全撈 public_listings：hosted PostgREST 的 max_rows（1000）會把超出的列靜默截掉。
// 第一次請求維持原樣（一趟、不帶 count）；剛好滿 1000 列才代表可能被截，
// 這時改走「全序排序 + range 分頁」補齊。fetchPage 的 order 要含唯一欄位 id。
const LISTINGS_PAGE_SIZE = 1000;

type Rows<T> = { data: T[] | null; error: unknown };

export async function fetchAllListings<T>(
  fetchFirst: () => PromiseLike<Rows<T>>,
  fetchPage: (from: number, to: number) => PromiseLike<Rows<T>>,
): Promise<T[]> {
  const first = await fetchFirst();
  if (first.error) throw first.error;
  const rows = first.data ?? [];
  if (rows.length < LISTINGS_PAGE_SIZE) return rows;

  const all: T[] = [];
  for (;;) {
    const page = await fetchPage(all.length, all.length + LISTINGS_PAGE_SIZE - 1);
    if (page.error) throw page.error;
    const got = page.data ?? [];
    all.push(...got);
    if (got.length < LISTINGS_PAGE_SIZE) return all;
  }
}
