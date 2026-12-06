// ============================================================
// PostgREST max_rows（本機與 hosted 預設皆 1000）截斷防線：真 DB、超過 1000 列。
// 假 client 的單元測試（paging.unit.test.ts）證明分頁演算法；這裡證明兩條真實
// 路徑接上了它——推薦網絡一代 1001 位不得少算、後台提領姓名搜尋命中過多要明確回 422。
// ============================================================
import { assert, assertEquals } from 'jsr:@std/assert@1';
import {
  adminClient,
  createTestUser,
  deleteTestUsers,
  ensureEdgeFunctionEnv,
  getActiveReferralCode,
  getUserAccessToken,
  payForUser,
} from './test-helpers.ts';

ensureEdgeFunctionEnv();
Deno.env.set('PAYUNI_MER_ID', 'TESTMER');
Deno.env.set('PAYUNI_HASH_KEY', '0123456789abcdef0123456789abcdef');
Deno.env.set('PAYUNI_HASH_IV', '0123456789ab');
Deno.env.set('PAYUNI_SANDBOX', 'false');
Deno.env.set('FRONTEND_URL', 'https://frontend.test');

const { app } = await import('./index.ts');
const client = adminClient();
const seeded: string[] = [];

async function getJson(path: string, token: string) {
  const res = await app.request(`/api${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// 分批並行建立使用者（auth.admin.createUser 每支都是一次 HTTP）
async function seedUsers(count: number, name: string): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 50) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(50, count - i) }, () => createTestUser(client, { name })),
    );
    for (const u of batch) {
      seeded.push(u.id);
      ids.push(u.id);
    }
  }
  return ids;
}

Deno.test('推薦網絡：一代 1001 位 → overview 總數不被 max_rows 截斷', async () => {
  const viewer = await createTestUser(client, { name: 'RowCap Viewer' });
  seeded.push(viewer.id);
  const { error: payErr } = await payForUser(client, viewer.id);
  if (payErr) throw new Error(`seed pay failed: ${payErr.message}`);
  // 確保觀看者有推薦碼（付款後建立）
  await getActiveReferralCode(client, viewer.id);

  const ids = await seedUsers(1001, 'RowCap 下線');
  // 直接寫邊：1001 次付款太慢，而被測的是「讀」不是「寫」
  for (let i = 0; i < ids.length; i += 500) {
    const { error } = await client.from('referral_edges').insert(
      ids.slice(i, i + 500).map((id) => ({ referee_user_id: id, referrer_user_id: viewer.id })),
    );
    if (error) throw new Error(`edge seed failed: ${error.message}`);
  }

  const token = await getUserAccessToken(client, viewer.email);
  const { status, body } = await getJson('/referrals/network/overview', token);
  assertEquals(status, 200);
  assertEquals(body.data.summary.firstGenCount, 1001, '一代總數必須是 1001，不是 1000');
});

Deno.test('admin 提領搜尋：姓名命中 151 位會員 → 200（內連過濾，無命中上限、無 422）', async () => {
  const admin = await createTestUser(client, { name: 'RowCap Admin' });
  seeded.push(admin.id);
  await client.from('profiles').update({ is_admin: true }).eq('id', admin.id);
  await seedUsers(151, 'RowCapSearchZ');

  const token = await getUserAccessToken(client, admin.email);
  const broad = await getJson('/admin/withdrawals?search=RowCapSearchZ', token);
  assertEquals(broad.status, 200, '命中很多會員不再是錯誤；這些會員沒有提領單 → 空結果');
  assertEquals(broad.body.data.withdrawals.length, 0);
  assertEquals(broad.body.data.total, 0);

  const narrow = await getJson('/admin/withdrawals?search=NoSuchMemberName', token);
  assertEquals(narrow.status, 200, '沒有命中是正常的空結果，不是錯誤');
});

Deno.test('cleanup（最後執行：清掉 row-cap 種子）', async () => {
  await deleteTestUsers(client, seeded);
});
