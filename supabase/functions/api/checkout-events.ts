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

/** 只收建立未滿 24 小時的單。 */
const ORDER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const BODY_MAX_BYTES = 1024;
const USER_AGENT_MAX = 300;
/** generateTradeNo 的格式：14 位台灣時間＋6 碼英數。不符就不查資料庫。 */
const TRADE_NO = /^\d{14}[A-Z0-9]{6}$/;
const STEPS: readonly string[] = ['submit', 'leave', 'back'];

export interface CheckoutEventDeps {
  // deno-lint-ignore no-explicit-any
  client: () => any;
  clientIp: (c: any) => string;
  rateLimit: (key: string, max: number, windowSeconds: number) => Promise<boolean>;
}

function parseEvent(raw: string): { tradeNo: string; step: string } | null {
  if (new TextEncoder().encode(raw).length > BODY_MAX_BYTES) return null;
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  const { tradeNo, step } = body ?? {};
  if (typeof tradeNo !== 'string' || !TRADE_NO.test(tradeNo)) return null;
  if (typeof step !== 'string' || !STEPS.includes(step)) return null;
  return { tradeNo, step };
}

async function recordEvent(c: any, deps: CheckoutEventDeps): Promise<void> {
  if (Number(c.req.header('content-length') ?? 0) > BODY_MAX_BYTES) return;
  const event = parseEvent(await c.req.text());
  if (!event) return;

  const allowed = await deps.rateLimit(
    `checkout-event:${deps.clientIp(c)}`,
    CHECKOUT_EVENT_RATE_MAX,
    CHECKOUT_EVENT_RATE_WINDOW_SECONDS,
  );
  if (!allowed) {
    console.error('[checkout-event] 超過限流，未寫入', event.tradeNo, event.step);
    return;
  }

  const client = deps.client();
  const { data: order, error: orderError } = await client.from('payment_orders')
    .select('id')
    .eq('transaction_id', event.tradeNo)
    .gt('created_at', new Date(Date.now() - ORDER_MAX_AGE_MS).toISOString())
    .maybeSingle();
  if (orderError) {
    console.error('[checkout-event] 查單失敗', event.tradeNo, event.step, orderError.message);
    return;
  }
  if (!order) return;

  // 重送（同單同步驟）不覆寫：第一次的時間才是判讀依據。
  const { error } = await client.from('payment_checkout_events').upsert({
    order_id: order.id,
    step: event.step,
    user_agent: c.req.header('user-agent')?.slice(0, USER_AGENT_MAX) ?? null,
  }, { onConflict: 'order_id,step', ignoreDuplicates: true });
  if (error) {
    console.error('[checkout-event] 寫入失敗', event.tradeNo, event.step, error.message);
  }
}

export function makeCheckoutEventHandler(deps: CheckoutEventDeps) {
  return async (c: any) => {
    try {
      await recordEvent(c, deps);
    } catch (e) {
      console.error('[checkout-event] 未預期的錯誤', e);
    }
    return c.body(null, 204);
  };
}
