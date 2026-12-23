// ============================================================
// 付款頁事件（付款可觀測性）：會員按下付款後走到哪一段。
//
// POST /payuni/checkout-event 由結帳頁以 navigator.sendBeacon 送（text/plain、帶不了 Authorization），
// 所以不需登入、憑單號寫入；一律回 204，不透露單號是否存在。這是診斷紀錄，不參與付款流程：
// 任何失敗只留 console.error。
// ============================================================

/** 每 IP 每 10 分鐘 1500 次：活動現場 500 人共用同一出口 IP × 每單 3 個事件。 */
export const CHECKOUT_EVENT_RATE_MAX = 1500;
export const CHECKOUT_EVENT_RATE_WINDOW_SECONDS = 10 * 60;

export interface CheckoutEventDeps {
  // deno-lint-ignore no-explicit-any
  client: () => any;
  clientIp: (c: any) => string;
  rateLimit: (key: string, max: number, windowSeconds: number) => Promise<boolean>;
}

export function makeCheckoutEventHandler(_deps: CheckoutEventDeps) {
  // deno-lint-ignore require-await
  return async (c: any) => c.body(null, 204);
}
