// ============================================================
// 測試專用 helper：連到本地 `supabase start` 實例的 service-role client
// 與測試使用者建立/清除工具。只給 *.test.ts 使用，不會被 index.ts import。
// ============================================================
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { healPaidPendingOrders } from './paid-pending-heal.ts';

// `supabase start` 固定用 CLI 內建的 demo JWT secret（這個 repo 的
// supabase/config.toml 沒有覆寫），所以本地端的 service-role key 是
// 公開、固定不變的值（`supabase status -o env` 印出來的 SERVICE_ROLE_KEY），
// 不是真正的密鑰。CI 若改用其他方式啟動本地 Supabase，可用環境變數覆寫。
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? 'http://127.0.0.1:54321';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ??
  'eyJhbGciOiJFUzI1NiIsImtpZCI6ImI4MTI2OWYxLTIxZDgtNGYyZS1iNzE5LWMyMjQwYTg0MGQ5MCIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MjA5OTUxNzg3NH0.NOO6XuN2hBOf4kSPXeCbtKxc55pJgRqmOJtLFMKmGH0KAYcOYo1el2sqZTVTi4kXPtgAghlLvX4nkUdQ3_cJFw';

export function adminClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

// 讓 index.ts 內部的 sb()（讀環境變數）指向同一個本地實例——
// 直接測 index.ts 匯出的函數/路由（app.request()）時需要。
export function ensureEdgeFunctionEnv(): void {
  Deno.env.set('SUPABASE_URL', SUPABASE_URL);
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', SERVICE_ROLE_KEY);
}

let counter = 0;

// 建立測試使用者：`referred_by_code` 仍走 user_metadata，讓
// handle_new_user() trigger 用跟真實註冊完全一樣的路徑解析
// referred_by_user_id；**姓名改用 service_role 直寫**。
//
// 為什麼姓名不能再走 metadata：20260726000002 起 handle_new_user() 不再讀
// `raw_user_meta_data ->> 'name'`（那條路徑對外可達、繞過所有格式驗證），
// 一律寫入空字串。繼續靠 metadata 帶姓名的話，所有依賴姓名的測試會靜默
// 拿到空字串。
//
// 為什麼是 service_role 直寫而不是改呼叫 `POST /auth/register`：後者要求
// name/phone/birthDate 皆非空，補上 phone/birth_date 會讓
// effective_registration_step 從 0 變 1，直接打壞
// registration-step-contract.test.ts 一系列斷言（它們依賴「剛建立、資料
// 未填的使用者 registrationStep 為 0」）。直寫是唯一保住那個不變式的做法，
// 同層 registration-step-contract.test.ts 的 fillBasicProfile 已是既有前例。
// **刻意只碰 name，不碰 phone/birth_date。**
export async function createTestUser(
  client: SupabaseClient,
  opts: { name: string; referredByCode?: string } = { name: 'Test User' },
): Promise<{ id: string; email: string }> {
  const email = `test-${Date.now()}-${counter++}@example.invalid`;
  const { data, error } = await client.auth.admin.createUser({
    email,
    password: crypto.randomUUID(),
    email_confirm: true,
    user_metadata: {
      ...(opts.referredByCode ? { referred_by_code: opts.referredByCode } : {}),
    },
  });
  if (error || !data.user) {
    throw new Error(`createTestUser failed: ${error?.message ?? 'no user returned'}`);
  }
  if (opts.name) {
    const { error: nameError } = await client
      .from('profiles')
      .update({ name: opts.name })
      .eq('id', data.user.id);
    if (nameError) {
      throw new Error(`createTestUser set name failed: ${nameError.message}`);
    }
  }
  return { id: data.user.id, email };
}

export async function deleteTestUsers(client: SupabaseClient, userIds: string[]): Promise<void> {
  for (const id of userIds) {
    await client.auth.admin.deleteUser(id).catch(() => {});
  }
}

// 「已付款待開通」：pending 訂單上已存 PayUni 的 SUCCESS 回應。TradeAmt 刻意
// 不是 1200——金額相符的話，任何走到 buildProfileResponse 的請求都會把它自癒成
// completed（單筆 complete_paid_pending_order 逐筆自癒），測試就會因錯的理由通過；金額不符
// 時自癒維持 pending 交人工裁決，這個狀態才穩定得住。
export async function seedPaidAwaitingActivation(
  client: SupabaseClient,
  userId: string,
): Promise<string> {
  const tradeNo = `TEST-AWAIT-${userId}-${counter++}`;
  const { error } = await client.from('payment_orders').insert({
    user_id: userId,
    amount: 1200,
    status: 'pending',
    payment_method: 'payuni',
    transaction_id: tradeNo,
    payuni_response: { Status: 'SUCCESS', TradeAmt: '999' },
  });
  if (error) throw new Error(`seedPaidAwaitingActivation failed: ${error.message}`);
  return tradeNo;
}

// 讓一個使用者「完成一次付款」的最短路徑：自己塞一筆 pending 訂單，
// 直接呼叫 process_successful_payment RPC（跳過 HTTP/webhook 層，
// 因為我們要測的是 DB 邏輯本身）。回傳 RPC 結果 + 這次用的 trade_no。
export async function payForUser(
  client: SupabaseClient,
  userId: string,
  opts: { tradeNo?: string; payuniResponse?: Record<string, unknown> } = {},
): Promise<{ tradeNo: string; data: any; error: any }> {
  const tradeNo = opts.tradeNo ?? `TEST-${userId}-${counter++}`;
  const { error: insertErr } = await client.from('payment_orders').insert({
    user_id: userId,
    amount: 1200,
    status: 'pending',
    payment_method: 'payuni',
    transaction_id: tradeNo,
  });
  if (insertErr) throw new Error(`payForUser insert failed: ${insertErr.message}`);

  const { data, error } = await client.rpc('process_successful_payment', {
    p_user_id: userId,
    p_trade_no: tradeNo,
    p_transaction_id: tradeNo,
    p_payuni_response: opts.payuniResponse ?? { Status: 'SUCCESS' },
  });

  return { tradeNo, data, error };
}

// 取得某測試使用者的真實 access token（給需要 requireAuth 的 HTTP 路由
// 測試用）：admin.generateLink 產生 magiclink 的 hashed_token，再用
// verifyOtp 換一個真的 session——不需要知道本地實例的 anon key。
export async function getUserAccessToken(client: SupabaseClient, email: string): Promise<string> {
  const { data: linkData, error: linkError } = await client.auth.admin.generateLink({
    type: 'magiclink',
    email,
  });
  if (linkError || !linkData?.properties?.hashed_token) {
    throw new Error(`getUserAccessToken generateLink failed: ${linkError?.message ?? 'no token'}`);
  }
  // verifyOtp 會把換到的 user session 存在 client 上，之後同一個 client 的
  // PostgREST 請求都會帶這個使用者的 Authorization、受 RLS 限制——所以
  // 一定要用丟棄式 client 來換 token，不能污染呼叫端的 admin client。
  const throwaway = adminClient();
  const { data: otpData, error: otpError } = await throwaway.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: 'email',
  });
  if (otpError || !otpData?.session?.access_token) {
    throw new Error(`getUserAccessToken verifyOtp failed: ${otpError?.message ?? 'no session'}`);
  }
  return otpData.session.access_token;
}

// 讓 index.ts 對某張表（或 view）的 PostgREST 讀取回 500，其餘請求照常——
// 驗證「查詢失敗必須 fail-closed」的 handler。可行的前提：index.ts 的 sb()
// 每次呼叫都新建 client，而 supabase-js 在建立 client 時才取用全域 fetch；
// 測試端的 adminClient() 早已建好、拿的是原本的 fetch，不受影響。
export async function withRestTableFailure<T>(
  tables: string[],
  run: () => Promise<T>,
  /** 只讓這些 HTTP 方法失敗（例：只壞寫入、讀取照常）；缺省＝全部。 */
  methods?: string[],
): Promise<T> {
  const original = globalThis.fetch;
  const hit = new RegExp(`/rest/v1/(${tables.join('|')})(\\?|$)`);
  globalThis.fetch = ((input: Request | URL | string, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (hit.test(url) && (!methods || methods.includes(method))) {
      return Promise.resolve(
        new Response(JSON.stringify({ code: 'XX000', message: 'injected failure' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }
    return original(input, init);
  }) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

export async function getActiveReferralCode(
  client: SupabaseClient,
  userId: string,
): Promise<string> {
  const { data } = await client
    .from('referral_codes')
    .select('code')
    .eq('user_id', userId)
    .eq('status', 'active')
    .single();
  if (!data) throw new Error(`getActiveReferralCode: no active code for ${userId}`);
  return data.code;
}

/**
 * 提領測試用的身分證字號。與 `createWithdrawableUser` 寫進 profiles 的值一致，
 * 需要驗證身分證的測試（/rewards/verify-id）也用它。
 */
export const TEST_ID_NUMBER = 'A123456789';

/**
 * 建出一個「可以申請提領」的會員：已付費、已加入推薦計畫、證件照齊、有點數。
 *
 * 原本是 `withdrawals.test.ts` 的檔內私有函式；階段 3.2 的會員詳情測試也需要
 * 同一組前置狀態，所以抽到這裡。**復用不先抽取就會變成複製貼上**，而兩份
 * 前置條件各自演化的那天，兩邊的測試會開始守著不同的「可提領」定義。
 */
export async function createWithdrawableUser(
  client: SupabaseClient,
  balance: number,
): Promise<{ id: string; email: string }> {
  const user = await createTestUser(client, { name: 'Withdraw User' });
  const { error } = await payForUser(client, user.id);
  if (error) throw new Error(`createWithdrawableUser: payForUser failed: ${error.message}`);
  await client.from('profiles').update({
    referral_program_joined: true,
    national_id: TEST_ID_NUMBER,
    id_card_front_path: `${user.id}/front.jpg`,
    id_card_back_path: `${user.id}/back.jpg`,
  }).eq('id', user.id);
  if (balance > 0) {
    await client.from('reward_transactions').insert({
      user_id: user.id,
      type: 'adjustment',
      amount: balance,
      description: '測試點數',
    });
  }
  return user;
}

/** 以固定的銀行資訊送出一筆提領申請。 */
export async function requestWithdrawal(
  client: SupabaseClient,
  userId: string,
  amount: number,
) {
  return await client.rpc('request_withdrawal', {
    p_user_id: userId,
    p_amount: amount,
    p_bank_code: '812',
    p_bank_account: '1234567890123',
  });
}

// 「已付款待開通」單的自癒，走正式路徑：Edge 的 healPaidPendingOrders 逐筆呼叫單筆 RPC
// （第 7 波 S4 drop 了單交易 wrapper complete_paid_pending_orders）。回傳形狀同舊 wrapper。
export function healPaidPendingForUser(client: SupabaseClient, userId?: string) {
  return healPaidPendingOrders(async (fn, args) => await client.rpc(fn, args), { userId });
}

/**
 * 執行 20261201000001 migration 裡 `-- backfill:begin`～`-- backfill:end` 之間的 SQL
 * （暫停 trg_profiles_updated → 回填 referred_by_written_at → 恢復），與正式套用時逐字相同。
 * 回填是一次性、不留函式（W8-19），所以測試直接讀 migration 檔，避免兩份 SQL 漂移。
 */
export async function runWrittenAtBackfill(sql: { unsafe: (q: string) => Promise<unknown> }) {
  const file = new URL('../../migrations/20261201000001_referral_written_at.sql', import.meta.url);
  const text = await Deno.readTextFile(file);
  const m = text.match(/-- backfill:begin\n([\s\S]*?)-- backfill:end/);
  if (!m) throw new Error('migration 找不到 backfill:begin～end 區段');
  await sql.unsafe(`begin;\n${m[1]}\ncommit;`);
}
