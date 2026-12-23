// 付款可觀測性（結帳頁）：記下會員按付款後走到哪一段。
//
// 送事件用 navigator.sendBeacon，不走 apiClient：換頁當下一般請求會被瀏覽器取消；而且 beacon 帶不了
// Authorization（後端憑單號寫入、不需登入），apiClient 的附 token 與 session 過期處理都用不上。
// 內容送純字串（text/plain），不觸發 preflight。
//
// 這裡全部是診斷用途：任何失敗都吞掉，絕不能擋住付款。
import { buildApiUrl } from './apiUrl';

export type CheckoutStep = 'submit' | 'leave' | 'back';
type Beacon = (url: string, body: string) => boolean;

/** 尚未有結果的付款嘗試。只用來決定要不要顯示提示，遺失無害。 */
export interface CheckoutAttempt {
  userId: string;
  tradeNo: string;
  at: number;
}

/** 帳號相關：登出、換帳號、無效 session 由 clearAccountLocalState 清除。 */
export const CHECKOUT_ATTEMPT_KEY = 'uknow:checkout-attempt';
export const CHECKOUT_ATTEMPT_TTL_MS = 24 * 60 * 60 * 1000;

function defaultBeacon(url: string, body: string): boolean {
  return navigator.sendBeacon(url, body);
}

export function sendCheckoutEvent(
  tradeNo: string,
  step: CheckoutStep,
  beacon: Beacon = defaultBeacon,
): void {
  try {
    beacon(buildApiUrl('/payuni/checkout-event'), JSON.stringify({ tradeNo, step }));
  } catch {
    // 不支援 beacon 或被擋：少一筆診斷紀錄，付款照常。
  }
}

export function saveCheckoutAttempt(userId: string, tradeNo: string): void {
  try {
    const attempt: CheckoutAttempt = { userId, tradeNo, at: Date.now() };
    localStorage.setItem(CHECKOUT_ATTEMPT_KEY, JSON.stringify(attempt));
  } catch {
    // 無痕模式寫不進去：回來時不會出現提示框，固定小字仍在。
  }
}

/** 這位會員 24 小時內、還沒有結果的付款嘗試；沒有、毀損、過期或屬於別人都回 null。 */
export function readCheckoutAttempt(userId: string): CheckoutAttempt | null {
  try {
    const raw = JSON.parse(localStorage.getItem(CHECKOUT_ATTEMPT_KEY) ?? 'null');
    if (typeof raw?.tradeNo !== 'string' || typeof raw.at !== 'number') return null;
    if (raw.userId !== userId || Date.now() - raw.at >= CHECKOUT_ATTEMPT_TTL_MS) return null;
    return raw;
  } catch {
    return null;
  }
}

export function clearCheckoutAttempt(): void {
  try {
    localStorage.removeItem(CHECKOUT_ATTEMPT_KEY);
  } catch {
    // 清不掉無妨：24 小時後失效。
  }
}
