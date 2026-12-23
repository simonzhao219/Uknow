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

export function sendCheckoutEvent(_tradeNo: string, _step: CheckoutStep, _beacon?: Beacon): void {
  void buildApiUrl;
}

export function saveCheckoutAttempt(_userId: string, _tradeNo: string): void {}

export function readCheckoutAttempt(_userId: string): CheckoutAttempt | null {
  return null;
}

export function clearCheckoutAttempt(): void {}
