// @vitest-environment jsdom
//
// 結帳頁對「預設推薦人（自動綁定）」的抑制契約——規劃書
// docs/plans/default-referral-code/plan.md §4、驗收情境 M：
//   1. isAutoReferral=true 時，用戶資訊確認卡不顯示推薦碼/推薦人。
//   2. 抑制必須下沉到資料擷取層：不得發出 GET /referrals/validate/<碼>
//      ——渲染層擋得再乾淨，回應本體（含推薦人真名）已跨過網路邊界。
//   3. 續約「新約」模式的推薦碼輸入框 placeholder 不得外洩預設碼。
//   4. 反向防護：手動填碼者（isAutoReferral=false）維持原顯示——
//      抑制不得誤傷使用者自己選的推薦人。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createContext, useMemo, useState, type ReactNode } from 'react';
import { formatTwDate, subscriptionLastDay, twDayOf } from '../utils/twDate';

const showToast = vi.fn();

// 結帳頁掛 useSubscription()（階段 10）：renewal 與 hasPendingWithdrawal
// 的單一來源。這裡替身掉，讓每個測試自行控制契約值。
const sub = vi.hoisted(() => ({
  value: null as unknown,
  refresh: vi.fn(),
}));

vi.mock('../hooks/useSubscription', () => ({
  useSubscription: () => sub.value,
}));

// 首購者的「登出，稍後再付款」與頁首「登出」共用同一支（D2）。
const funnelLogout = vi.hoisted(() => ({ logout: vi.fn(async () => {}), isLoggingOut: false }));
vi.mock('../hooks/useFunnelLogout', () => ({ useFunnelLogout: () => funnelLogout }));

vi.mock('../App', () => ({
  UserContext: createContext<any>({ user: null, setUser: () => {} }),
}));

const getSessionMock = vi.hoisted(() => ({
  impl: (): Promise<unknown> =>
    Promise.resolve({ data: { session: { access_token: 'test-token' } } }),
}));

vi.mock('../utils/supabase/client', () => ({
  createClient: () => ({
    auth: {
      // 需要可用 session：checkPendingUser 的 localStorage 分支會驗證它，
      // 而 fetchReferrerInfo 的網路層測試正要觀察「拿到 session 之後
      // 還會不會發請求」——永不 resolve 的做法會讓斷言變成假陽性。
      getSession: () => getSessionMock.impl(),
    },
  }),
}));

vi.mock('./notifications/NotificationContext', () => ({
  useNotification: () => ({ showToast, showSuccess: vi.fn(), showNotification: vi.fn() }),
}));

const { PaymentCheckout } = await import('./PaymentCheckout');
const { RequireMembershipRoute } = await import('./RequireMembershipRoute');
const { UserContext } = await import('../App');

/** 記錄所有 fetch 呼叫的 URL；回應給空殼 json。 */
function spyFetch() {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(String(url));
      return {
        ok: true,
        json: async () => ({ success: true, referrerName: '不該被看到的名字' }),
      } as Response;
    }),
  );
  return calls;
}

function seedPendingUser(overrides: Record<string, unknown>) {
  localStorage.setItem(
    'pendingUser',
    JSON.stringify({
      name: '測試使用者',
      birthDate: '1990-01-01',
      nationalId: 'A123456789',
      phone: '0912345678',
      email: 'user@example.invalid',
      ...overrides,
    }),
  );
}

function renderPage() {
  return render(
    <MemoryRouter>
      <PaymentCheckout />
    </MemoryRouter>,
  );
}

// 10 天前到期：isRenewal=true（renewal 契約值由 useSubscription 提供）
const recentEnd = new Date(Date.now() - 10 * 86400_000).toISOString();

// 過期超過一年的舊值：舊 canExtend 邏輯會藏起續約選項；它自算的錨點
// （2023-04-03）也與契約值不同，能分辨畫面吃的是哪個來源。
const longExpiredEnd = '2023-04-02T15:59:59.999Z';

const RENEWAL = {
  extendAnchorDate: '2024-04-03',
  extendEndDate: '2025-04-02',
  backfillCount: 3,
  backfillAmount: 3600,
  backfillFinalEndDate: '2027-04-02',
  expiredForMonths: 25,
  hasPaidAnyBackfill: false,
  paidBackfillCount: 0,
  paidBackfillAmount: 0,
  freshForfeitPoints: 100,
  freshForfeitReferrals: 2,
};

function setSubscription(
  renewal: unknown,
  hasPendingWithdrawal = false,
  { isLoading = false, lastFetchFailed = false } = {},
) {
  sub.value = {
    subscriptionData: {
      hasSubscription: false,
      status: 'expired',
      activeUntil: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      renewal,
      hasPendingWithdrawal,
    },
    isLoading,
    isValidating: false,
    lastFetchFailed,
    refresh: sub.refresh,
  };
}

beforeEach(() => {
  setSubscription(RENEWAL);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PaymentCheckout', () => {
  it('自動綁定者：確認卡不顯示推薦碼，且不發 /referrals/validate 請求', async () => {
    const calls = spyFetch();
    seedPendingUser({ referredByCode: '8048876', isAutoReferral: true });
    renderPage();

    // 等 localStorage 分支跑完（確認卡出現）
    await waitFor(() => expect(screen.getByText(/姓名：測試使用者/)).toBeTruthy());

    expect(screen.queryByText(/推薦碼：/)).toBeNull();
    expect(screen.queryByText(/推薦人：/)).toBeNull();
    // 網路層抑制：資料擷取早退必須與渲染條件用同一個旗標
    await waitFor(() => {
      expect(calls.filter((u) => u.includes('/referrals/validate'))).toEqual([]);
    });
  });

  it('手動填碼者：確認卡照常顯示推薦碼與快取的推薦人姓名', async () => {
    spyFetch();
    seedPendingUser({
      referredByCode: '8048901',
      isAutoReferral: false,
      referrerName: '王小明',
    });
    renderPage();

    await waitFor(() => expect(screen.getByText(/推薦碼：8048901/)).toBeTruthy());
    expect(screen.getByText(/推薦人：王小明/)).toBeTruthy();
  });

  it('首購者按登出稍後再付款時走與頁首相同的 useFunnelLogout', async () => {
    spyFetch();
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    const btn = await screen.findByTestId('cancel-payment-button');
    expect(btn.textContent).toBe('登出，稍後再付款');
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect(funnelLogout.logout).toHaveBeenCalledTimes(1));
  });

  it('續約者按稍後再說時不登出、不走 useFunnelLogout', async () => {
    spyFetch();
    seedPendingUser({ registrationStep: 3, subscriptionEndDate: recentEnd });
    renderPage();
    const btn = await screen.findByTestId('cancel-payment-button');
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn);
    expect(funnelLogout.logout).not.toHaveBeenCalled();
  });

  it('首購者（付款前）保有編輯鈕，不顯示資料已鎖定的說明', async () => {
    spyFetch();
    seedPendingUser({ registrationStep: 1 });
    renderPage();

    await waitFor(() => expect(screen.getByText(/姓名：測試使用者/)).toBeTruthy());
    expect(screen.getByTestId('edit-profile-button')).toBeTruthy();
    expect(screen.queryByTestId('profile-locked-note')).toBeNull();
  });

  it('註冊已完成（step 3）但無訂閱紀錄的快取，同樣不顯示編輯鈕', async () => {
    spyFetch();
    seedPendingUser({ registrationStep: 3 });
    renderPage();

    await waitFor(() => expect(screen.getByText(/姓名：測試使用者/)).toBeTruthy());
    expect(screen.queryByTestId('edit-profile-button')).toBeNull();
    expect(screen.getByTestId('profile-locked-note')).toBeTruthy();
  });

  it('自動綁定者選新約：推薦碼輸入框 placeholder 不外洩預設碼', async () => {
    spyFetch();
    seedPendingUser({
      referredByCode: '8048876',
      isAutoReferral: true,
      subscriptionEndDate: recentEnd,
    });
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));

    const input = screen.getByTestId('new-referral-code-input') as HTMLInputElement;
    expect(input.placeholder).toBe('輸入推薦碼');
  });

  it('手動填碼者選新約：placeholder 維持「目前：<碼>」提示', async () => {
    spyFetch();
    seedPendingUser({
      referredByCode: '8048901',
      isAutoReferral: false,
      referrerName: '王小明',
      subscriptionEndDate: recentEnd,
    });
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));

    const input = screen.getByTestId('new-referral-code-input') as HTMLInputElement;
    expect(input.placeholder).toBe('目前：8048901');
  });
});

// 階段 10（renewal-backfill / AC-2·4·14·17 + Q11 + A14）：補繳制結帳頁。
describe('PaymentCheckout 補繳制', () => {
  function seedLongExpired(overrides: Record<string, unknown> = {}) {
    seedPendingUser({
      referredByCode: '8048901',
      isAutoReferral: false,
      referrerName: '王小明',
      subscriptionEndDate: longExpiredEnd,
      ...overrides,
    });
  }

  it('過期超過一年時續約仍可選且為預設，日期吃契約值非 localStorage 舊值', async () => {
    spyFetch();
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    const extendCard = screen.getByTestId('renewal-mode-extend');

    // A1：續約永遠可選——舊「無法接續原效期」文案不得再出現。
    expect(screen.queryByText(/無法接續原效期/)).toBeNull();
    // isRenewal 一律預設 extend（canExtend 已拆除）。
    expect(extendCard.getAttribute('aria-pressed')).toBe('true');
    // 日期來自契約 renewal（2024-04-03 起、2025-04-02 迄），不是
    // localStorage 舊 subscriptionEndDate 自算的 2023-04-03。
    expect(extendCard.textContent).toContain('2024/04/03');
    expect(extendCard.textContent).toContain('2025/04/02');
    expect(extendCard.textContent).not.toContain('2023/04/03');
  });

  it('extend 選中時揭露補繳筆數、總額、補完到期日與已過期時長', async () => {
    spyFetch();
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    const disclosure = screen.getByTestId('backfill-disclosure');
    expect(disclosure.textContent).toContain('3 筆');
    expect(disclosure.textContent).toMatch(/NT\$\s?3,600/);
    expect(disclosure.textContent).toContain('2027/04/02');
    expect(disclosure.textContent).toContain('已過期 2 年 1 個月');
  });

  it('fresh 選中展開清空揭露具體數字，文案不洩漏預設推薦碼機制', async () => {
    spyFetch();
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));

    // A14：事前揭露將清空的具體數字。
    const forfeit = screen.getByTestId('fresh-forfeit-disclosure');
    expect(forfeit.textContent).toContain('100 點');
    expect(forfeit.textContent).toContain('2 位');

    // Q11：對使用者而言「沒填就是沒有上一代」——不得出現「預設推薦碼」，
    // 也不得承諾「維持原推薦關係」（A10 之後留空 = 離開原上代）。
    const section = screen.getByTestId('renewal-mode-section');
    expect(section.textContent).not.toContain('預設推薦碼');
    expect(section.textContent).not.toContain('維持原推薦關係');
    // Q11 正向面：必須傳達「這會改變既有推薦關係」——只驗「不包含」擋不住文案被弱化成
    // 首購式說明。留空的後果依後端會套用的來源說（W5-51）：這裡 renewal 沒帶
    // freshDefaultReferrerAvailable（空窗）→ 視為不可用 → 維持原本的推薦人。
    expect(section.textContent).toContain('選擇新約會重新建立推薦關係');
    expect(section.textContent).toContain('維持原本的推薦人');
  });

  it('fresh 卡片顯示新約的具體效期迄日（AC-2），不是只講起算規則', async () => {
    spyFetch();
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    const freshCard = screen.getByTestId('renewal-mode-fresh');
    // 今天起算一年的最後一天（鏡射 SQL 的前端預覽）。
    const expected = formatTwDate(subscriptionLastDay(twDayOf(new Date())));
    expect(freshCard.textContent).toContain(expected);
    expect(freshCard.textContent).toMatch(/NT\$\s?1,200/);
  });

  it('hasPendingWithdrawal 時 fresh 卡片停用並提供提領進度入口', async () => {
    spyFetch();
    setSubscription(RENEWAL, true);
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    const freshCard = screen.getByTestId('renewal-mode-fresh') as HTMLButtonElement;

    expect(freshCard.getAttribute('aria-disabled')).toBe('true');
    expect(freshCard.disabled).toBe(true);
    // a11y（plan §4）：停用原因用 aria-describedby 錨定到說明文字，
    // 螢幕閱讀器在按鈕上就聽得到「為什麼不能選」。
    expect(freshCard.getAttribute('aria-describedby')).toBe('pending-withdrawal-note');
    expect(document.getElementById('pending-withdrawal-note')).toBeTruthy();
    // 說明原因 + 查看提領進度入口（A16 僅改措辭與入口，不做自助取消）。
    const section = screen.getByTestId('renewal-mode-section');
    expect(section.textContent).toContain('審核');
    expect(screen.getByTestId('view-withdrawal-progress')).toBeTruthy();

    // 點停用的 fresh 不改變選擇，extend 維持預設。
    fireEvent.click(freshCard);
    expect(screen.getByTestId('renewal-mode-extend').getAttribute('aria-pressed')).toBe('true');
  });

  it('renewal 缺漏時兩個續費選項停用並顯示重試（AC-17）', async () => {
    spyFetch();
    setSubscription(null);
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    const extendCard = screen.getByTestId('renewal-mode-extend') as HTMLButtonElement;
    const freshCard = screen.getByTestId('renewal-mode-fresh') as HTMLButtonElement;

    expect(extendCard.disabled).toBe(true);
    expect(freshCard.disabled).toBe(true);
    expect(screen.getByText(/暫時無法載入續約資訊/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('renewal-info-retry'));
    expect(sub.refresh).toHaveBeenCalled();
  });

  it('續約者註冊資訊預設摺疊成一行摘要，點開後展開明細', async () => {
    spyFetch();
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    // 摺疊態：明細（生日/手機等）不可見，摘要列在。
    expect(screen.queryByText(/生日：1990-01-01/)).toBeNull();
    expect(screen.getByTestId('profile-summary-toggle')).toBeTruthy();

    fireEvent.click(screen.getByTestId('profile-summary-toggle'));
    expect(screen.getByText(/生日：1990-01-01/)).toBeTruthy();
    expect(screen.getByText(/推薦人：王小明/)).toBeTruthy();
  });

  // 續約者必有完成過的付款 → 資料已鎖定（/auth/register 403、reset-registration
  // 400）。「編輯」按下必定失敗，不該出現；改在明細裡說明怎麼變更。
  it('續約者不顯示編輯鈕，展開明細可見聯繫客服的說明', async () => {
    spyFetch();
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    expect(screen.queryByTestId('edit-profile-button')).toBeNull();

    fireEvent.click(screen.getByTestId('profile-summary-toggle'));
    const note = screen.getByTestId('profile-locked-note').textContent ?? '';
    expect(note).toContain('LINE');
    // 明列哪些欄位要找客服；推薦人例外是同頁續約區塊選新約可自助更換（§6.2），
    // 不補這半句，註記會與下方的新約選項互相矛盾。
    expect(note).toContain('姓名、身分證字號、生日、手機與推薦人');
    expect(note).toContain('續約選新約可更換推薦人');
  });

  it('renewal 載入中顯示載入態而非錯誤文案（四狀態表第 2 列）', async () => {
    spyFetch();
    setSubscription(null, false, { isLoading: true });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    // 還在抓不是錯誤：skeleton 在、AC-17 的錯誤文案與重試不得出現。
    expect(screen.getByTestId('renewal-info-loading')).toBeTruthy();
    expect(screen.queryByText(/暫時無法載入續約資訊/)).toBeNull();
    expect(screen.queryByTestId('renewal-info-retry')).toBeNull();
  });

  it('剛過期未付過且只差 1 筆的退化分支不出現補繳語彙但含到期日', async () => {
    spyFetch();
    setSubscription({
      ...RENEWAL,
      extendEndDate: '2025-04-02',
      backfillCount: 1,
      backfillAmount: 1200,
      backfillFinalEndDate: '2025-04-02',
      expiredForMonths: 3,
    });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    const disclosure = screen.getByTestId('backfill-disclosure');
    // plan §4 退化分支：最常見的「剛過期」一般續約不得被說成「補繳」。
    expect(disclosure.textContent).not.toContain('補繳');
    expect(disclosure.textContent).toContain('2025/04/02');
    expect(disclosure.textContent).toMatch(/NT\$\s?1,200/);
  });
});

// 階段 11（renewal-backfill / AC-7 前端面 + AC-15）：補繳進度與二次確認。
describe('PaymentCheckout 補繳進度與付款確認', () => {
  function seedLongExpired(overrides: Record<string, unknown> = {}) {
    seedPendingUser({
      referredByCode: '8048901',
      isAutoReferral: false,
      referrerName: '王小明',
      subscriptionEndDate: longExpiredEnd,
      ...overrides,
    });
  }

  // 已付 1 筆補繳後的契約狀態：錨點前進一年、還差 2 筆。
  const RENEWAL_IN_PROGRESS = {
    ...RENEWAL,
    extendAnchorDate: '2025-04-03',
    extendEndDate: '2026-04-02',
    backfillCount: 2,
    backfillAmount: 2400,
    hasPaidAnyBackfill: true,
    paidBackfillCount: 1,
    paidBackfillAmount: 1200,
    freshForfeitPoints: 0,
    freshForfeitReferrals: 0,
  };

  it('已付過補繳時顯示已補至日期與剩餘筆數進度', async () => {
    spyFetch();
    setSubscription(RENEWAL_IN_PROGRESS);
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    const progress = screen.getByTestId('backfill-progress');
    // 已補至 = extendAnchorDate − 1 天（目前實際效期迄日；不用迄日反推
    // 一年——迄日落在 02-29 時會少一天）。
    expect(progress.textContent).toContain('已補至 2025/04/02');
    expect(progress.textContent).toContain('還差 2 筆');
  });

  it('選擇新約時補繳進度收於續約卡內，確認框仍唸出已付數字', async () => {
    spyFetch();
    setSubscription(RENEWAL_IN_PROGRESS);
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    // extend 選中時進度可見（plan §4：選項卡片內顯示）。
    expect(screen.getByTestId('backfill-progress')).toBeTruthy();

    // 切到 fresh：進度隨續約卡收合——關鍵資訊由 AC-15 確認框接手，
    // 付款前仍會唸出已付筆數/金額/已補至日期，決策點不漏。
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    expect(screen.queryByTestId('backfill-progress')).toBeNull();

    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    const dialog = await screen.findByTestId('fresh-confirm-dialog');
    expect(dialog.textContent).toContain('付款 1 筆');
    expect(dialog.textContent).toContain('已補至 2025/04/02');
  });

  it('曾有進度、背景重整失敗時顯示進度暫時無法讀取並可重試（四狀態表第 4 列）', async () => {
    spyFetch();
    setSubscription(RENEWAL_IN_PROGRESS, false, { lastFetchFailed: true });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    // 不靜默降級：舊進度照常顯示，但明講可能過期並給重試。
    const stale = screen.getByTestId('backfill-progress-stale');
    expect(stale.textContent).toContain('進度暫時無法讀取');
    expect(screen.getByTestId('backfill-progress')).toBeTruthy();

    fireEvent.click(screen.getByTestId('backfill-progress-refresh'));
    expect(sub.refresh).toHaveBeenCalled();
  });

  it('未付過補繳者背景重整失敗時沿用舊資料，不另外插提示', async () => {
    spyFetch();
    setSubscription(RENEWAL, false, { lastFetchFailed: true });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    // plan §4 第 4 列只在 hasPaidAnyBackfill 時不靜默；其餘沿用舊資料即可。
    expect(screen.queryByTestId('backfill-progress-stale')).toBeNull();
  });

  it('renewal 缺漏的退化分支不出現補繳語彙，但原到期日仍可見', async () => {
    spyFetch();
    setSubscription(null);
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    expect(screen.queryByText(/已補至/)).toBeNull();
    expect(screen.queryByText(/還差/)).toBeNull();
    expect(screen.queryByText(/補繳/)).toBeNull();
    // 標頭的「您的會籍已於 <日期> 到期」不依賴 renewal，退化時仍在。
    expect(screen.getByText(/到期/)).toBeTruthy();
  });

  it('fresh 有可清空資產時按付款先彈確認，未確認不得送單', async () => {
    const calls = spyFetch();
    setSubscription(RENEWAL); // freshForfeitPoints 100 / referrals 2
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    // 切換選項本身不彈窗（AC-15：順序是卡片內揭露 → 付款時確認）。
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    expect(screen.queryByTestId('fresh-confirm-dialog')).toBeNull();

    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    const dialog = await screen.findByTestId('fresh-confirm-dialog');
    // 內容含將清空的具體數字。
    expect(dialog.textContent).toContain('100 點');
    expect(dialog.textContent).toContain('2 位');
    // 未點確認前不得送單。
    expect(calls.filter((u) => u.includes('/payuni/prepare'))).toEqual([]);
    // 新約清空累積且無法復原＝不可逆確認框，確認鈕紅實心（§12.11，#354 裁決 #10）。
    expect(screen.getByTestId('fresh-confirm-action').classList.contains('bg-destructive')).toBe(
      true,
    );

    fireEvent.click(screen.getByTestId('fresh-confirm-action'));
    await waitFor(() => {
      expect(calls.filter((u) => u.includes('/payuni/prepare')).length).toBe(1);
    });
  });

  it('補繳中途改選 fresh 的確認含效期不退還警語', async () => {
    const calls = spyFetch();
    setSubscription(RENEWAL_IN_PROGRESS); // hasPaidAnyBackfill=true、無可清空資產
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    fireEvent.click(screen.getByTestId('payuni-pay-button'));

    const dialog = await screen.findByTestId('fresh-confirm-dialog');
    // AC-15（plan §4 範本）：唸出本輪已付的具體筆數與金額，不是只有
    // 「已付」二字——字面斷言擋不住數字缺漏。
    expect(dialog.textContent).toContain('付款 1 筆');
    expect(dialog.textContent).toMatch(/NT\$\s?1,200/);
    expect(dialog.textContent).toContain('已補至 2025/04/02');
    expect(dialog.textContent).toContain('退還');
    // 零值子句不唸：這個情境沒有可清空資產，不得出現「0 點」贅句。
    expect(dialog.textContent).not.toContain('0 點');
    expect(calls.filter((u) => u.includes('/payuni/prepare'))).toEqual([]);
  });

  // W5-7（業主 2026-11-04 裁決，S6 階段 6 反向斷言）：新約無條件二次確認——沒有資產時也
  // 要確認，因為新約一定會動到推薦關係。無資產時確認鈕是流程鈕（墨黑，W5-51／§12.11）。
  it('fresh 無資產且未付過補繳時，仍先彈確認且確認鈕是流程鈕', async () => {
    const calls = spyFetch();
    setSubscription({
      ...RENEWAL,
      backfillCount: 1,
      backfillAmount: 1200,
      freshForfeitPoints: 0,
      freshForfeitReferrals: 0,
      freshDefaultReferrerAvailable: true,
    });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    fireEvent.click(screen.getByTestId('payuni-pay-button'));

    const dialog = await screen.findByTestId('fresh-confirm-dialog');
    expect(dialog.textContent).toContain('目前沒有點數或推薦紀錄需要清空');
    expect(dialog.textContent).toContain('您的推薦人將改變');
    expect(screen.getByTestId('fresh-confirm-action').classList.contains('bg-destructive')).toBe(
      false,
    );
    expect(calls.filter((u) => u.includes('/payuni/prepare'))).toEqual([]);
    fireEvent.click(screen.getByTestId('fresh-confirm-action'));
    await waitFor(() => {
      expect(calls.filter((u) => u.includes('/payuni/prepare')).length).toBe(1);
    });
  });

  it('fresh 留空且預設推薦人不可用時，確認框與說明都寫維持原推薦人', async () => {
    spyFetch();
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: false });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    expect(screen.getByTestId('fresh-code-hint').textContent).toContain('維持原本的推薦人');
    expect((screen.getByTestId('new-referral-code-input') as HTMLInputElement).placeholder).toBe(
      '目前：8048901',
    );
    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    const dialog = await screen.findByTestId('fresh-confirm-dialog');
    expect(dialog.textContent).not.toContain('推薦人將改');
    expect(dialog.textContent).toContain('您的推薦人維持不變');
  });

  it('fresh 留空且預設推薦人可用時，說明寫推薦人將改變、不提示目前的碼', async () => {
    spyFetch();
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    expect(screen.getByTestId('fresh-code-hint').textContent).toContain('不填則推薦人將改變');
    expect((screen.getByTestId('new-referral-code-input') as HTMLInputElement).placeholder).toBe(
      '輸入推薦碼',
    );
  });

  // 第 6 波 S6（W5-63、W6-28）：現任推薦人就是預設推薦人時，留空推薦人不變。
  it('預設即現任：確認框、說明、placeholder 與預設不可用時完全相同', async () => {
    spyFetch();
    setSubscription({
      ...RENEWAL,
      freshDefaultReferrerAvailable: true,
      freshDefaultReferrerIsCurrent: true,
    });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    expect(screen.getByTestId('fresh-code-hint').textContent).toContain('維持原本的推薦人');
    expect(screen.getByTestId('fresh-code-hint').textContent).not.toContain('將改變');
    expect((screen.getByTestId('new-referral-code-input') as HTMLInputElement).placeholder).toBe(
      '目前：8048901',
    );
    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    const dialog = await screen.findByTestId('fresh-confirm-dialog');
    expect(dialog.textContent).toContain('您的推薦人維持不變');
    expect(dialog.textContent).not.toContain('推薦人將改變');
  });

  it('新推薦碼欄平時以說明文字為描述', async () => {
    spyFetch();
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedLongExpired();
    renderPage();

    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const hint = screen.getByTestId('fresh-code-hint');
    expect(hint.id).toBe('fresh-code-hint');
    expect(screen.getByTestId('new-referral-code-input').getAttribute('aria-describedby')).toBe(
      'fresh-code-hint',
    );
  });
});

// R0 審查回填（#380 必修 2）：換推薦人驗證的「查無」與「暫時讀不到」分開
// （ui-ux §6）。端點需登入且有限流，429／5xx／網路錯誤都不代表碼無效——
// 一律說「推薦碼不存在或已失效」會讓使用者以為碼打錯而改掉、丟掉推薦關係。
describe('PaymentCheckout 換推薦人驗證', () => {
  /** 只讓 /referrals/validate/ 回指定狀態；其餘請求照舊回空殼。 */
  function stubValidate(respond: () => Promise<Response>) {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(String(url));
        if (String(url).includes('/referrals/validate/')) return respond();
        return { ok: true, status: 200, json: async () => ({}) } as Response;
      }),
    );
    return calls;
  }

  async function enterNewCode(code: string) {
    seedPendingUser({
      referredByCode: '8048876',
      isAutoReferral: true,
      subscriptionEndDate: recentEnd,
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const input = screen.getByTestId('new-referral-code-input');
    fireEvent.change(input, { target: { value: code } });
    fireEvent.blur(input);
  }

  it('推薦碼無效時，描述先指錯誤訊息再指說明文字', async () => {
    stubValidate(
      async () => ({ ok: true, status: 200, json: async () => ({ valid: false }) }) as Response,
    );
    await enterNewCode('8048999');
    await waitFor(() => expect(screen.getByText('推薦碼不存在或已失效')).toBeTruthy());
    expect(screen.getByTestId('new-referral-code-input').getAttribute('aria-describedby')).toBe(
      'new-referral-code-error fresh-code-hint',
    );
  });

  it('429 時顯示稍後再試，不說推薦碼不存在或已失效', async () => {
    stubValidate(
      async () =>
        ({
          ok: false,
          status: 429,
          json: async () => ({
            valid: false,
            error: { code: 'rate_limited', message: '請求過於頻繁，請稍後再試' },
          }),
        }) as Response,
    );
    await enterNewCode('8048901');

    expect(await screen.findByText('請求過於頻繁，請稍後再試')).toBeTruthy();
    expect(screen.queryByText('推薦碼不存在或已失效')).toBeNull();
  });

  it('網路錯誤時顯示暫時無法驗證，不說推薦碼不存在或已失效', async () => {
    stubValidate(async () => {
      throw new TypeError('Failed to fetch');
    });
    await enterNewCode('8048901');

    expect(await screen.findByText('暫時無法驗證，請稍後再試')).toBeTruthy();
    expect(screen.queryByText('推薦碼不存在或已失效')).toBeNull();
  });

  it('後端明確回 valid=false 時才說推薦碼不存在或已失效', async () => {
    stubValidate(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ valid: false, error: { message: '推薦碼不存在或已失效' } }),
        }) as Response,
    );
    await enterNewCode('8048901');

    expect(await screen.findByText('推薦碼不存在或已失效')).toBeTruthy();
  });

  it('暫時無法驗證時按付款不送單，提示是稍後再試而不是未通過', async () => {
    const calls = stubValidate(async () => {
      throw new TypeError('Failed to fetch');
    });
    setSubscription({ ...RENEWAL, freshForfeitPoints: 0, freshForfeitReferrals: 0 });
    await enterNewCode('8048901');
    await screen.findByText('暫時無法驗證，請稍後再試');

    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('推薦碼暫時無法驗證，請稍後再試', 'warning'),
    );
    expect(calls.filter((u) => u.includes('/payuni/prepare'))).toEqual([]);
  });

  // #380 增量審查 P2-2：只有 429 用後端訊息；503「服務暫時無法使用」像整站掛了。
  it('503 時顯示暫時無法驗證，不外露服務暫時無法使用', async () => {
    stubValidate(
      async () =>
        ({
          ok: false,
          status: 503,
          json: async () => ({ valid: false, error: { message: '服務暫時無法使用' } }),
        }) as Response,
    );
    await enterNewCode('8048901');

    expect(await screen.findByText('暫時無法驗證，請稍後再試')).toBeTruthy();
    expect(screen.queryByText('服務暫時無法使用')).toBeNull();
  });

  // #380 增量審查 P2-1：暫時無法驗證後，按付款就是重試（不必再點進輸入框）。
  // 重驗通過也不在同一次點擊送單：送單讀的是點擊當下的狀態，會漏帶新推薦碼，
  // 新約就變成沒有推薦人——所以先亮出推薦人，讓使用者確認後再按一次。
  it('暫時無法驗證後按付款會重驗，通過時先顯示推薦人，再按一次才帶碼送單', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    let validateCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        requests.push({ url: String(url), init });
        if (String(url).includes('/referrals/validate/')) {
          validateCalls += 1;
          if (validateCalls === 1) throw new TypeError('Failed to fetch');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              valid: true,
              referrer: { userName: '新推薦人', listingName: null },
            }),
          } as Response;
        }
        return { ok: true, status: 200, json: async () => ({}) } as Response;
      }),
    );
    setSubscription({ ...RENEWAL, freshForfeitPoints: 0, freshForfeitReferrals: 0 });
    await enterNewCode('8048901');
    await screen.findByText('暫時無法驗證，請稍後再試');

    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    expect((await screen.findByTestId('new-referrer-name')).textContent).toBe('推薦人：新推薦人');
    expect(validateCalls).toBe(2);
    expect(requests.filter((r) => r.url.includes('/payuni/prepare'))).toEqual([]);

    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    // W5-7：新約一律先二次確認（無資產也一樣），確認後才送單。
    fireEvent.click(await screen.findByTestId('fresh-confirm-action'));
    await waitFor(() =>
      expect(requests.filter((r) => r.url.includes('/payuni/prepare')).length).toBe(1),
    );
    const prepare = requests.find((r) => r.url.includes('/payuni/prepare'));
    expect(JSON.parse(String(prepare?.init?.body))).toMatchObject({
      renewalMode: 'fresh',
      referredByCode: '8048901',
    });
  });
});

// T1-B §2.6（R11）：沒有 pendingUser 時結帳頁自己讀 /profile；暫時性故障不再踢去登入頁，
// 停在結帳頁顯示重試外框。只有 401／404 才導 /login。
describe('結帳頁冷載入的暫時性故障', () => {
  function stubProfile(...statuses: number[]) {
    const seq = [...statuses];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (/\/profile(\?|$)/.test(String(url))) {
          const status = seq.length > 1 ? (seq.shift() as number) : seq[0];
          const body =
            status === 200
              ? { registrationStep: 1, name: '王小明' }
              : status === 404
                ? { error: { code: 'PROFILE_MISSING', message: '用戶不存在' } }
                : {};
          return new Response(JSON.stringify(body), { status });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }),
    );
  }

  function renderAtCheckout() {
    return render(
      <MemoryRouter initialEntries={['/payment/checkout']}>
        <Routes>
          <Route path="/payment/checkout" element={<PaymentCheckout />} />
          <Route path="/login" element={<p>登入頁</p>} />
        </Routes>
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    localStorage.removeItem('pendingUser');
    getSessionMock.impl = () =>
      Promise.resolve({ data: { session: { access_token: 'test-token' } } });
  });

  // R4 P2-5：閘道層 404（無 PROFILE_MISSING 碼）不是帳號異常，是暫時性故障。
  it('/profile 回不帶碼的 404（閘道層）時停在結帳頁顯示重試外框，不導登入頁', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Not Found', { status: 404 })),
    );
    renderAtCheckout();
    expect(await screen.findByTestId('auth-degraded')).toBeTruthy();
    expect(screen.queryByText('登入頁')).toBeNull();
  });

  // T1-B 未修：getSession 因 Auth 暫時性錯誤回 session:null，不是「未登入」。
  it('getSession 因暫時性 Auth 錯誤回 null 時顯示重試外框，不導登入頁', async () => {
    getSessionMock.impl = () =>
      Promise.resolve({ data: { session: null }, error: { name: 'AuthRetryableFetchError' } });
    renderAtCheckout();
    expect(await screen.findByTestId('auth-degraded')).toBeTruthy();
    expect(screen.queryByText('登入頁')).toBeNull();
  });

  it('getSession 擲例外時顯示重試外框，不導登入頁', async () => {
    getSessionMock.impl = () => Promise.reject(new Error('storage locked'));
    renderAtCheckout();
    expect(await screen.findByTestId('auth-degraded')).toBeTruthy();
    expect(screen.queryByText('登入頁')).toBeNull();
  });

  it('getSession 乾淨回 null（真的沒登入）時照舊導登入頁', async () => {
    getSessionMock.impl = () => Promise.resolve({ data: { session: null }, error: null });
    renderAtCheckout();
    expect(await screen.findByText('登入頁')).toBeTruthy();
  });

  it('/profile 5xx 時停在結帳頁顯示重試外框，不導登入頁', async () => {
    stubProfile(503);
    renderAtCheckout();
    expect(await screen.findByTestId('auth-degraded')).toBeTruthy();
    expect(screen.queryByText('登入頁')).toBeNull();
  });

  it('按重試後 /profile 恢復時外框消失', async () => {
    stubProfile(503, 200);
    renderAtCheckout();
    fireEvent.click(await screen.findByRole('button', { name: '重試' }));
    await waitFor(() => expect(screen.queryByTestId('auth-degraded')).toBeNull());
    expect(screen.queryByText('登入頁')).toBeNull();
  });

  // #488 審查 P2-3：context 的 user 還在時 AuthPage 會立刻把人導回會員中心，異常說明看不到——先清 user。
  it('/profile 404 時先清 context 的 user 再導登入頁', async () => {
    stubProfile(404);
    const setUser = vi.fn();
    const { UserContext } = await import('../App');
    render(
      <UserContext.Provider value={{ user: { id: 'u1' }, setUser } as never}>
        <MemoryRouter initialEntries={['/payment/checkout']}>
          <Routes>
            <Route path="/payment/checkout" element={<PaymentCheckout />} />
            <Route path="/login" element={<p>登入頁</p>} />
          </Routes>
        </MemoryRouter>
      </UserContext.Provider>,
    );
    expect(await screen.findByText('登入頁')).toBeTruthy();
    expect(setUser).toHaveBeenCalledWith(null);
  });

  it.each([401, 404])('/profile %i 時照舊導登入頁', async (status) => {
    stubProfile(status);
    renderAtCheckout();
    expect(await screen.findByText('登入頁')).toBeTruthy();
  });
});

// W5-5（pay P2-9＝auth P2-1，第 5 波 S2 階段 6）：停權者不得付款。結帳頁顯示與會員區相同的
// 停權說明、不渲染付款鈕；localStorage 快照沒有停權欄位，以背景 /profile 覆蓋；後端 403
// ACCOUNT_SUSPENDED 是快照過時時的最後一道。
describe('停權者的結帳頁', () => {
  function stubBackend(opts: {
    profile?: Record<string, unknown> | 'pending';
    prepare?: { status: number; body: unknown };
  }) {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(String(url));
        if (/\/profile(\?|$)/.test(String(url))) {
          if (opts.profile === 'pending') return new Promise<Response>(() => {});
          return new Response(JSON.stringify(opts.profile ?? { registrationStep: 1 }), {
            status: 200,
          });
        }
        if (String(url).includes('/payuni/prepare') && opts.prepare) {
          return new Response(JSON.stringify(opts.prepare.body), { status: opts.prepare.status });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }),
    );
    return calls;
  }

  const SUSPENDED_PROFILE = {
    registrationStep: 1,
    name: '停權者',
    birthDate: '1990-01-01',
    nationalId: 'A12****789',
    phone: '0912345678',
    suspended: true,
  };

  beforeEach(() => {
    localStorage.removeItem('pendingUser');
    getSessionMock.impl = () =>
      Promise.resolve({ data: { session: { access_token: 'test-token' } } });
  });

  it('API 讀到停權時顯示停權說明，不顯示付款鈕', async () => {
    stubBackend({ profile: SUSPENDED_PROFILE });
    renderPage();
    expect(await screen.findByText('帳號已停權')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('客服');
    expect(screen.queryByTestId('payuni-pay-button')).toBeNull();
    expect(screen.queryByTestId('edit-profile-button')).toBeNull();
  });

  it('本機快照進頁、背景 /profile 回停權時切到停權說明', async () => {
    stubBackend({ profile: SUSPENDED_PROFILE });
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    expect(await screen.findByText('帳號已停權')).toBeTruthy();
    expect(screen.queryByTestId('payuni-pay-button')).toBeNull();
  });

  it('本機快照進頁、背景 /profile 還沒回來前付款鈕停用', async () => {
    stubBackend({ profile: 'pending' });
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    const pay = await screen.findByTestId('payuni-pay-button');
    expect((pay as HTMLButtonElement).disabled).toBe(true);
  });

  it('載入中（尚未拿到 profile）不渲染付款鈕', async () => {
    getSessionMock.impl = () => new Promise(() => {});
    renderPage();
    expect(await screen.findByText('載入中...')).toBeTruthy();
    expect(screen.queryByTestId('payuni-pay-button')).toBeNull();
  });

  it('停權的首購者出口是登出，走與頁首相同的 useFunnelLogout', async () => {
    stubBackend({ profile: SUSPENDED_PROFILE });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '登出' }));
    await waitFor(() => expect(funnelLogout.logout).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('link', { name: '回首頁' })).toBeNull();
  });

  it('停權的續費者出口是回首頁，不登出', async () => {
    stubBackend({
      profile: { ...SUSPENDED_PROFILE, registrationStep: 3, subscriptionEndDate: recentEnd },
    });
    renderPage();
    expect(await screen.findByRole('link', { name: '回首頁' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '登出' })).toBeNull();
  });

  it('送單收到 403 ACCOUNT_SUSPENDED 時切到停權說明，不跳錯誤 toast', async () => {
    stubBackend({
      profile: { registrationStep: 1, name: '快照過時' },
      prepare: {
        status: 403,
        body: {
          success: false,
          error: { code: 'ACCOUNT_SUSPENDED', message: '帳號已停權，請聯絡客服' },
        },
      },
    });
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    const pay = await screen.findByTestId('payuni-pay-button');
    await waitFor(() => expect((pay as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(pay);
    expect(await screen.findByText('帳號已停權')).toBeTruthy();
    expect(screen.queryByTestId('payuni-pay-button')).toBeNull();
    expect(showToast).not.toHaveBeenCalledWith(expect.anything(), 'error');
  });
});

// 第 5 波 S6 階段 6：續費身分以伺服器為準（pay P1-1 前端、W5-54）、prepare 的新拒絕
// （RENEWAL_MODE_REQUIRED、PAYMENT_PENDING_ACTIVATION、REFERRAL_CYCLE）、填回原推薦人的碼（W5-55）。
describe('PaymentCheckout 續費身分與建單拒絕', () => {
  const RENEWER_PROFILE = {
    registrationStep: 3,
    name: '續費者',
    birthDate: '1990-01-01',
    nationalId: 'A12****789',
    phone: '0912345678',
    email: 'user@example.invalid',
    subscriptionEndDate: recentEnd,
    accountStatus: 'expired',
    referredByCode: '8048901',
    isAutoReferral: false,
  };

  function stubBackend(opts: {
    profile?:
      | Record<string, unknown>
      | 'pending'
      | 'error'
      | Array<Record<string, unknown> | 'error'>;
    prepare?: { status: number; body: unknown; raw?: string } | 'network-error';
    validateName?: string;
    /** validate 直接回這個本體（例如 { valid:false, error:{ message } }）。 */
    validateBody?: unknown;
    /** prepare 被呼叫之後，/profile 改回這份（例如另一分頁剛付完款）。 */
    profileAfterPrepare?: Record<string, unknown>;
  }) {
    const calls: string[] = [];
    let profileCall = 0;
    let prepared = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(String(url));
        if (/\/profile(\?|$)/.test(String(url))) {
          const p = Array.isArray(opts.profile)
            ? opts.profile[Math.min(profileCall++, opts.profile.length - 1)]
            : opts.profile;
          if (prepared && opts.profileAfterPrepare) {
            return new Response(JSON.stringify(opts.profileAfterPrepare), { status: 200 });
          }
          if (p === 'pending') return new Promise<Response>(() => {});
          if (p === 'error') return new Response('{}', { status: 500 });
          return new Response(JSON.stringify(p ?? { registrationStep: 1 }), { status: 200 });
        }
        if (String(url).includes('/referrals/validate/')) {
          if (opts.validateBody !== undefined) {
            return new Response(JSON.stringify(opts.validateBody), { status: 200 });
          }
          return new Response(
            JSON.stringify({ valid: true, referrer: { userName: opts.validateName ?? '王小明' } }),
            { status: 200 },
          );
        }
        const prepare = opts.prepare;
        if (String(url).includes('/payuni/prepare')) prepared = true;
        if (String(url).includes('/payuni/prepare') && prepare) {
          if (prepare === 'network-error') throw new TypeError('Failed to fetch');
          if (prepare.raw !== undefined) {
            return new Response(prepare.raw, { status: prepare.status });
          }
          return new Response(JSON.stringify(prepare.body), { status: prepare.status });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }),
    );
    return calls;
  }

  function renderWithRoutes() {
    return render(
      <MemoryRouter initialEntries={['/payment/checkout']}>
        <Routes>
          <Route path="/payment/checkout" element={<PaymentCheckout />} />
          <Route path="/payment/result" element={<p>開通中頁</p>} />
          <Route path="/dashboard" element={<p>會員中心頁</p>} />
        </Routes>
      </MemoryRouter>,
    );
  }

  // 真守衛＋有狀態的 context：/dashboard 經 RequireMembershipRoute，context 只在
  // ingestProfile 之後才變 active（與 App 一致）。stub 路由測不到導頁迴圈（R6 P1-1）。
  function renderWithGuard(initialUser: Record<string, unknown>) {
    function Harness({ children }: { children: ReactNode }) {
      const [user, setUser] = useState<Record<string, unknown> | null>(initialUser);
      const value = useMemo(
        () => ({
          user,
          isLoggedIn: true,
          isAdmin: false,
          isLoadingUser: false,
          setUser,
          refreshUser: async () => null,
          ingestProfile: setUser,
        }),
        [user],
      );
      return <UserContext.Provider value={value}>{children}</UserContext.Provider>;
    }
    return render(
      <MemoryRouter initialEntries={['/payment/checkout']}>
        <Harness>
          <Routes>
            <Route path="/payment/checkout" element={<PaymentCheckout />} />
            <Route path="/payment/result" element={<p>開通中頁</p>} />
            <Route
              path="/dashboard"
              element={
                <RequireMembershipRoute>
                  <p>會員中心頁</p>
                </RequireMembershipRoute>
              }
            />
          </Routes>
        </Harness>
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    localStorage.removeItem('pendingUser');
    getSessionMock.impl = () =>
      Promise.resolve({ data: { session: { access_token: 'test-token' } } });
    setSubscription(RENEWAL);
  });

  it('本機首購快照、伺服器說是過期續費者時，切成續約／新約雙模式', async () => {
    stubBackend({ profile: RENEWER_PROFILE });
    seedPendingUser({ registrationStep: 2 });
    renderPage();
    expect(await screen.findByTestId('renewal-mode-section')).toBeTruthy();
  });

  it('背景確認會員狀態時顯示確認中文案，不沿用停權字樣', async () => {
    stubBackend({ profile: 'pending' });
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    expect(await screen.findByText('正在確認您的會員狀態…')).toBeTruthy();
    expect(screen.queryByText(/停權/)).toBeNull();
  });

  it('本機首購快照、背景確認失敗時仍可付款（W5-54 首購放行、後端兜底）', async () => {
    stubBackend({ profile: 'error' });
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    const pay = await screen.findByTestId('payuni-pay-button');
    await waitFor(() => expect((pay as HTMLButtonElement).disabled).toBe(false));
  });

  it('背景確認失敗時顯示暫時無法確認＋重試，重試成功後切成雙模式（W5-54）', async () => {
    stubBackend({ profile: ['error', RENEWER_PROFILE] });
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    expect(await screen.findByText('暫時無法確認會員狀態')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重試' }));
    expect(await screen.findByTestId('renewal-mode-section')).toBeTruthy();
    expect(screen.queryByText('暫時無法確認會員狀態')).toBeNull();
  });

  it('送單收到 RENEWAL_MODE_REQUIRED 時重抓會員資料並提示選擇續約或新約', async () => {
    stubBackend({
      profile: [{ registrationStep: 1 }, RENEWER_PROFILE],
      prepare: {
        status: 400,
        body: {
          success: false,
          error: { code: 'RENEWAL_MODE_REQUIRED', message: '請選擇續約或新約' },
        },
      },
    });
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    const pay = await screen.findByTestId('payuni-pay-button');
    await waitFor(() => expect((pay as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(pay);
    const notice = await screen.findByText('已更新您的會員資料，請選擇續約或新約');
    expect(notice.closest('[role="status"]')).toBeTruthy();
    expect(screen.getByTestId('renewal-mode-section')).toBeTruthy();
  });

  it('RENEWAL_MODE_REQUIRED 後重抓仍判不出續費時，請聯絡客服並停用付款', async () => {
    stubBackend({
      profile: [{ registrationStep: 1 }, { registrationStep: 1 }],
      prepare: {
        status: 400,
        body: {
          success: false,
          error: { code: 'RENEWAL_MODE_REQUIRED', message: '請選擇續約或新約' },
        },
      },
    });
    seedPendingUser({ registrationStep: 1 });
    renderPage();
    const pay = await screen.findByTestId('payuni-pay-button');
    await waitFor(() => expect((pay as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(pay);
    expect(await screen.findByText(/無法確認您的會員資料，請聯絡客服/)).toBeTruthy();
    expect((screen.getByTestId('payuni-pay-button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('送單收到 409 已付款待開通時導到開通中頁', async () => {
    stubBackend({
      profile: { registrationStep: 1 },
      prepare: {
        status: 409,
        body: {
          success: false,
          error: { code: 'PAYMENT_PENDING_ACTIVATION', message: '付款已完成，開通處理中' },
          lastTradeNo: 'T-PAID',
        },
      },
    });
    seedPendingUser({ registrationStep: 1 });
    renderWithRoutes();
    const pay = await screen.findByTestId('payuni-pay-button');
    await waitFor(() => expect((pay as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(pay);
    expect(await screen.findByText('開通中頁')).toBeTruthy();
  });

  it('409 缺單號時不導向，顯示客服入口並停用付款', async () => {
    stubBackend({
      profile: { registrationStep: 1 },
      prepare: {
        status: 409,
        body: {
          success: false,
          error: { code: 'PAYMENT_PENDING_ACTIVATION', message: '付款已完成，開通處理中' },
        },
      },
    });
    seedPendingUser({ registrationStep: 1 });
    renderWithRoutes();
    const pay = await screen.findByTestId('payuni-pay-button');
    await waitFor(() => expect((pay as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(pay);
    expect(await screen.findByText(/付款已完成，開通處理中，請聯絡客服/)).toBeTruthy();
    expect(screen.queryByText('開通中頁')).toBeNull();
    expect((screen.getByTestId('payuni-pay-button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('新約碼在自己推薦網絡內（REFERRAL_CYCLE）時標在碼欄位並標記無效', async () => {
    stubBackend({
      profile: RENEWER_PROFILE,
      validateName: '一代會員',
      prepare: {
        status: 400,
        body: {
          success: false,
          error: {
            code: 'REFERRAL_CYCLE',
            message: '此推薦碼屬於您的推薦網絡成員，無法作為推薦人',
          },
        },
      },
    });
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedPendingUser({ ...RENEWER_PROFILE });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const input = screen.getByTestId('new-referral-code-input');
    fireEvent.change(input, { target: { value: '8048777' } });
    fireEvent.blur(input);
    await screen.findByTestId('new-referrer-name');
    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    fireEvent.click(await screen.findByTestId('fresh-confirm-action'));
    expect(await screen.findByText('此推薦碼屬於您的推薦網絡成員，無法作為推薦人')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  async function startFreshSubmit(prepare: Parameters<typeof stubBackend>[0]['prepare']) {
    stubBackend({ profile: RENEWER_PROFILE, validateName: '一代會員', prepare });
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedPendingUser({ ...RENEWER_PROFILE });
    renderWithRoutes();
    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const input = screen.getByTestId('new-referral-code-input');
    fireEvent.change(input, { target: { value: '8048777' } });
    fireEvent.blur(input);
    await screen.findByTestId('new-referrer-name');
    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    fireEvent.click(await screen.findByTestId('fresh-confirm-action'));
    return input;
  }

  it('送單 400 說推薦碼不可用時，欄位改無效、清掉推薦人名並聚焦', async () => {
    const input = await startFreshSubmit({
      status: 400,
      body: { success: false, error: '不能使用自己的推薦碼' },
    });
    expect(await screen.findByText('不能使用自己的推薦碼')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByTestId('new-referrer-name')).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('送單遇非 JSON 的閘道頁時，顯示友善文案而不是解析錯誤', async () => {
    await startFreshSubmit({ status: 502, body: null, raw: '<html>Bad Gateway</html>' });
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('暫時無法建立訂單，請稍後再試', 'error'),
    );
    expect(showToast).not.toHaveBeenCalledWith(expect.stringMatching(/Unexpected token/), 'error');
  });

  it('送單斷網時，顯示暫時無法建立訂單而不是 Failed to fetch', async () => {
    await startFreshSubmit('network-error');
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('暫時無法建立訂單，請稍後再試', 'error'),
    );
    expect(showToast).not.toHaveBeenCalledWith('Failed to fetch', 'error');
  });

  it('送單 400 已有有效訂閱時，重抓會員資料後導向 /dashboard', async () => {
    await startFreshSubmit({
      status: 400,
      body: { success: false, error: '已有有效訂閱，請到期後再續約' },
    });
    expect(await screen.findByText('會員中心頁')).toBeTruthy();
  });

  it('送單 400 已有有效訂閱時，導頁前把最新會員資料寫進 context，不被守衛彈回結帳頁', async () => {
    stubBackend({
      profile: RENEWER_PROFILE,
      validateName: '一代會員',
      prepare: { status: 400, body: { success: false, error: '已有有效訂閱，請到期後再續約' } },
      profileAfterPrepare: { ...RENEWER_PROFILE, accountStatus: 'active' },
    });
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedPendingUser({ ...RENEWER_PROFILE });
    renderWithGuard({ ...RENEWER_PROFILE });
    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const input = screen.getByTestId('new-referral-code-input');
    fireEvent.change(input, { target: { value: '8048777' } });
    fireEvent.blur(input);
    await screen.findByTestId('new-referrer-name');
    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    fireEvent.click(await screen.findByTestId('fresh-confirm-action'));
    expect(await screen.findByText('會員中心頁')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('會員中心頁')).toBeTruthy();
    expect(screen.queryByTestId('payuni-pay-button')).toBeNull();
  });

  it('掛載時伺服器說會籍已生效，導 /dashboard 前先寫進 context', async () => {
    stubBackend({ profile: { ...RENEWER_PROFILE, accountStatus: 'active' } });
    seedPendingUser({ ...RENEWER_PROFILE });
    renderWithGuard({ ...RENEWER_PROFILE });
    expect(await screen.findByText('會員中心頁')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('會員中心頁')).toBeTruthy();
  });

  it('新約碼欄填自己的碼時，欄位顯示後端的專屬文案而不是預設的不存在', async () => {
    stubBackend({
      profile: RENEWER_PROFILE,
      validateBody: { valid: false, error: { message: '不能使用自己的推薦碼' } },
    });
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedPendingUser({ ...RENEWER_PROFILE });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const input = screen.getByTestId('new-referral-code-input');
    fireEvent.change(input, { target: { value: '8048901' } });
    fireEvent.blur(input);
    expect(await screen.findByText('不能使用自己的推薦碼')).toBeTruthy();
    expect(screen.queryByText('推薦碼不存在或已失效')).toBeNull();
  });

  it('沒有本機快照、/profile 回已生效時，導 /dashboard 前先寫進 context，不被守衛彈回', async () => {
    stubBackend({ profile: { ...RENEWER_PROFILE, accountStatus: 'active' } });
    renderWithGuard({ ...RENEWER_PROFILE });
    expect(await screen.findByText('會員中心頁')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('會員中心頁')).toBeTruthy();
  });

  it('輪詢發現會籍已生效時，導 /dashboard 前先寫進 context', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // 第一次（掛載確認）仍是過期，第二次（5 秒輪詢）才是已生效。
      stubBackend({
        profile: [RENEWER_PROFILE, { ...RENEWER_PROFILE, accountStatus: 'active' }],
      });
      seedPendingUser({ ...RENEWER_PROFILE });
      renderWithGuard({ ...RENEWER_PROFILE });
      await vi.advanceTimersByTimeAsync(500);
      await vi.advanceTimersByTimeAsync(7000);
      expect(await screen.findByText('會員中心頁')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(500);
      expect(screen.queryByText('會員中心頁')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('驗證在飛時改碼，晚到的舊回應不得蓋掉新碼的狀態，離開欄位仍會重驗', async () => {
    let releaseFirst: (r: Response) => void = () => {};
    const newCodeCalls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (/\/profile(\?|$)/.test(String(url))) {
          return new Response(JSON.stringify(RENEWER_PROFILE), { status: 200 });
        }
        if (String(url).includes('/referrals/validate/')) {
          // 現任推薦人的碼（掛載時查）不算；只追蹤使用者在新碼欄輸入的兩個碼。
          if (String(url).endsWith('/8048555')) {
            newCodeCalls.push('8048555');
            return new Promise<Response>((r) => (releaseFirst = r));
          }
          if (String(url).endsWith('/8048777')) newCodeCalls.push('8048777');
          return new Response(JSON.stringify({ valid: true, referrer: { userName: '新碼會員' } }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }),
    );
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedPendingUser({ ...RENEWER_PROFILE });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const input = screen.getByTestId('new-referral-code-input');
    fireEvent.change(input, { target: { value: '8048555' } });
    fireEvent.blur(input);
    await waitFor(() => expect(newCodeCalls).toEqual(['8048555']));
    fireEvent.change(input, { target: { value: '8048777' } });
    releaseFirst(
      new Response(JSON.stringify({ valid: false, error: { message: '不能使用自己的推薦碼' } }), {
        status: 200,
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('不能使用自己的推薦碼')).toBeNull();
    fireEvent.blur(input);
    expect(await screen.findByTestId('new-referrer-name')).toBeTruthy();
    expect(newCodeCalls).toEqual(['8048555', '8048777']);
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('REFERRAL_CYCLE 標記後離開碼欄位不重驗，環的原因留在欄位上', async () => {
    stubBackend({
      profile: RENEWER_PROFILE,
      validateName: '一代會員',
      prepare: {
        status: 400,
        body: {
          success: false,
          error: {
            code: 'REFERRAL_CYCLE',
            message: '此推薦碼屬於您的推薦網絡成員，無法作為推薦人',
          },
        },
      },
    });
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedPendingUser({ ...RENEWER_PROFILE });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const input = screen.getByTestId('new-referral-code-input');
    fireEvent.change(input, { target: { value: '8048777' } });
    fireEvent.blur(input);
    await screen.findByTestId('new-referrer-name');
    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    fireEvent.click(await screen.findByTestId('fresh-confirm-action'));
    await screen.findByText('此推薦碼屬於您的推薦網絡成員，無法作為推薦人');
    fireEvent.blur(input);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('new-referrer-name')).toBeNull();
    expect(screen.getByText('此推薦碼屬於您的推薦網絡成員，無法作為推薦人')).toBeTruthy();
  });

  it('新約填回現任推薦人的碼時，確認框寫推薦人維持（W5-55）', async () => {
    stubBackend({ profile: RENEWER_PROFILE, validateName: '王小明' });
    setSubscription({ ...RENEWAL, freshDefaultReferrerAvailable: true });
    seedPendingUser({ ...RENEWER_PROFILE });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('renewal-mode-section')).toBeTruthy());
    fireEvent.click(screen.getByTestId('renewal-mode-fresh'));
    const input = screen.getByTestId('new-referral-code-input');
    fireEvent.change(input, { target: { value: '8048901' } });
    fireEvent.blur(input);
    await screen.findByTestId('new-referrer-name');
    fireEvent.click(screen.getByTestId('payuni-pay-button'));
    const dialog = await screen.findByTestId('fresh-confirm-dialog');
    expect(dialog.textContent).toContain('您的推薦人維持 王小明');
  });
});

// 付款可觀測性（docs/uknow-software-specification.md §6）：送往統一金流前記 submit；紀錄失敗不得擋付款。
describe('PaymentCheckout 付款事件', () => {
  const TRADE = '20261223172100ABC123';
  let order: string[] = [];
  let bodies: string[] = [];

  function setup(beacon: (body: string) => boolean) {
    order = [];
    bodies = [];
    getSessionMock.impl = () =>
      Promise.resolve({ data: { session: { access_token: 'test-token', user: { id: 'u1' } } } });
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: (_url: string, body: string) => {
        order.push('beacon');
        bodies.push(body);
        return beacon(body);
      },
    });
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {
      order.push('form.submit');
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('/payuni/prepare')
          ? ({
              ok: true,
              status: 200,
              json: async () => ({
                success: true,
                data: { apiUrl: 'https://gateway.test/', MerID: 'M', tradeNo: TRADE },
              }),
            } as Response)
          : ({ ok: false, status: 503, json: async () => ({}) } as Response),
      ),
    );
    seedPendingUser({ registrationStep: 1 });
  }

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'sendBeacon');
    getSessionMock.impl = () =>
      Promise.resolve({ data: { session: { access_token: 'test-token' } } });
  });

  async function pay() {
    renderPage();
    const btn = await screen.findByTestId('payuni-pay-button');
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect(order).toContain('form.submit'));
  }

  it('送出表單前先送 submit 事件，並記下這位會員的付款嘗試', async () => {
    setup(() => true);
    await pay();
    expect(order).toEqual(['beacon', 'form.submit']);
    expect(JSON.parse(bodies[0])).toEqual({ tradeNo: TRADE, step: 'submit' });
    expect(JSON.parse(localStorage.getItem('uknow:checkout-attempt') ?? 'null')).toMatchObject({
      userId: 'u1',
      tradeNo: TRADE,
    });
  });

  it('beacon 與 localStorage 都擲錯時，付款表單照樣送出、沒有錯誤提示', async () => {
    setup(() => {
      throw new Error('blocked');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    await pay();
    expect(order).toEqual(['beacon', 'form.submit']);
    expect(setItem).toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalledWith(expect.anything(), 'error');
  });
});

// 付款頁打不開時怎麼辦（規格書 §6）：送出後畫面可能停住，所以內容必須在按付款之前就看得到。
describe('PaymentCheckout 付款提示', () => {
  const TRADE = '20261223172100ABC123';
  const NETWORK = /付款頁超過 1 分鐘沒打開？請換另一個網路（Wi-Fi 或行動網路）/;
  const NO_REPAY = /輸入過卡號或收到刷卡通知，請先不要再付，聯絡 LINE 官方帳號 @uknow/;
  const TITLE = '付款頁沒有打開嗎？';

  /** /profile 回 200（profile）或失敗；prepare 的回應可自訂。 */
  function setup({ profileOk = true, prepare }: { profileOk?: boolean; prepare?: unknown } = {}) {
    getSessionMock.impl = () =>
      Promise.resolve({ data: { session: { access_token: 'test-token', user: { id: 'u1' } } } });
    const profile = {
      name: '測試使用者',
      birthDate: '1990-01-01',
      nationalId: 'A123456789',
      phone: '0912345678',
      email: 'user@example.invalid',
      registrationStep: 1,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/payuni/prepare') && prepare) return prepare as Response;
        return {
          ok: profileOk,
          status: profileOk ? 200 : 503,
          json: async () => (profileOk ? profile : {}),
        } as Response;
      }),
    );
    seedPendingUser({ registrationStep: 1 });
  }

  function seedAttempt(userId = 'u1') {
    localStorage.setItem(
      'uknow:checkout-attempt',
      JSON.stringify({ userId, tradeNo: TRADE, at: Date.now() }),
    );
  }

  async function ready() {
    renderPage();
    const btn = await screen.findByTestId('payuni-pay-button');
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
    return btn;
  }

  afterEach(() => {
    getSessionMock.impl = () =>
      Promise.resolve({ data: { session: { access_token: 'test-token' } } });
  });

  it('按付款前就看得到換網路、別重複付款、客服帳號，且緊接在付款鈕之後', async () => {
    setup();
    const btn = await ready();
    const help = screen.getByTestId('payment-help');
    expect(help.textContent).toMatch(NETWORK);
    expect(help.textContent).toMatch(NO_REPAY);
    expect(btn.nextElementSibling).toBe(help);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('有未完成的付款嘗試時換成明顯提示框，內容相同、付款鈕仍可按', async () => {
    setup();
    seedAttempt();
    const btn = await ready();
    expect(await screen.findByText(TITLE)).toBeTruthy();
    const help = screen.getByTestId('payment-help');
    expect(help.querySelector('[data-slot="status-callout"]')).toBeTruthy();
    expect(screen.getAllByText(NETWORK)).toHaveLength(1);
    expect(help.textContent).toMatch(NO_REPAY);
    expect(btn.hasAttribute('disabled')).toBe(false);
  });

  it('別的會員留下的嘗試不出提示框，只有固定小字', async () => {
    setup();
    seedAttempt('someone-else');
    await ready();
    expect(screen.getByTestId('payment-help').textContent).toMatch(NETWORK);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('由上一頁快取還原時在同一個常駐區塊內換成提示框，讀屏才會念', async () => {
    setup();
    await ready();
    const help = screen.getByTestId('payment-help');
    expect(help.getAttribute('aria-live')).toBe('polite');
    seedAttempt();
    fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.getByTestId('payment-help')).toBe(help);
    // 播報交給外層；內層再有 role="status" 會被念兩次。
    expect(help.querySelector('[role="status"]')).toBeNull();
  });

  it('會員狀態讀取失敗的提示存在時不出提示框，固定小字保留', async () => {
    setup({ profileOk: false });
    seedAttempt();
    await ready();
    expect(await screen.findByText('暫時無法確認會員狀態')).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByTestId('payment-help').textContent).toMatch(NO_REPAY);
  });

  it('續約資訊載入失敗的提示存在時不出提示框，固定小字保留', async () => {
    setup();
    seedPendingUser({ registrationStep: 3, subscriptionEndDate: recentEnd });
    setSubscription(null, false, { lastFetchFailed: true });
    seedAttempt();
    await ready();
    expect(screen.getByTestId('renewal-info-retry')).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByTestId('payment-help').textContent).toMatch(NO_REPAY);
  });

  it('還在確認會員狀態時不出提示框（可能已付款、即將導走），確認完才出', async () => {
    setup();
    seedAttempt();
    const respond = globalThis.fetch;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (...args: Parameters<typeof fetch>) => {
        await gate;
        return respond(...args);
      }),
    );
    renderPage();
    expect(await screen.findByText('正在確認您的會員狀態…')).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByTestId('payment-help').textContent).toMatch(NETWORK);
    release();
    expect(await screen.findByText(TITLE)).toBeTruthy();
  });

  it('續約資訊背景重抓失敗但畫面沒有任何提示時，提示框照出', async () => {
    setup();
    seedPendingUser({ registrationStep: 3, subscriptionEndDate: recentEnd });
    setSubscription(RENEWAL, false, { lastFetchFailed: true });
    seedAttempt();
    renderPage();
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.queryByTestId('backfill-progress-stale')).toBeNull();
  });

  it('出現「付款已完成，開通處理中」時收起提示框，不互相矛盾', async () => {
    setup({
      prepare: {
        ok: false,
        status: 409,
        json: async () => ({
          success: false,
          error: { code: 'PAYMENT_PENDING_ACTIVATION', message: 'x' },
        }),
      },
    });
    seedAttempt();
    const btn = await ready();
    expect(await screen.findByText(TITLE)).toBeTruthy();
    fireEvent.click(btn);
    expect(await screen.findByText(/付款已完成，開通處理中/)).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
  });
});
