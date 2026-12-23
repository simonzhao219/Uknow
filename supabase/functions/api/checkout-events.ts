// ============================================================
// 付款頁事件（付款可觀測性）：會員按下付款後走到哪一段。
//
// POST /payuni/checkout-event 由結帳頁以 navigator.sendBeacon 送（text/plain、帶不了 Authorization），
// 所以不需登入、憑單號寫入；一律回 204，不透露單號是否存在。這是診斷紀錄，不參與付款流程：
// 任何失敗只留 console.error。
//
// alertRepeatedCheckout：/payuni/prepare 建單成功後呼叫。同一會員 30 分鐘內第 3 次建單、都沒有付款結果
// → 一則 error 告警（推 LINE），業主不用等客人反映。
// ============================================================
import { twDayOf } from './tw-dates.ts';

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

/** 邊讀邊數，超過上限就停：端點不需登入，不能先把任意大的內容整包讀進記憶體。超過回 null。 */
async function readLimitedBody(req: Request): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > BODY_MAX_BYTES) return null;
  const reader = req.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > BODY_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

function parseEvent(raw: string): { tradeNo: string; step: string } | null {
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
  const raw = await readLimitedBody(c.req.raw);
  const event = raw === null ? null : parseEvent(raw);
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

export const REPEATED_CHECKOUT_SOURCE = 'checkout_repeated_no_result';
const REPEATED_CHECKOUT_THRESHOLD = 3;
const REPEATED_CHECKOUT_WINDOW_MS = 30 * 60 * 1000;
/**
 * 各步時限（合計 2 秒）：資料庫變慢時也不能拖住付款。分開計時，去重查詢卡住時寫入仍有自己的時間，
 * 「查不到就照寫」才成立。
 */
const COUNT_TIMEOUT_MS = 800;
const DEDUPE_TIMEOUT_MS = 500;
const INSERT_TIMEOUT_MS = 700;

/** LINE 只推 message 前 60 字：單號、次數、該做什麼、手冊小節都要在裡面。 */
function repeatedCheckoutMessage(tradeNo: string, count: number): string {
  return `【付款頁多次沒結果・請開 Claude 處理】單號末 6 碼 ${
    tradeNo.slice(-6)
  }，已建單 ${count} 次。` +
    '見〈會員說付款頁打不開〉（supabase/README）。同一會員 30 分鐘內多次按付款都沒有付款結果；付款完成後會自動標處理。';
}

/**
 * best-effort：不擲錯，最多等 2 秒（三步時限合計）。
 *
 * 去重不用 logSystemAlertOnce：那支只看未處理的告警，標處理後同日會再推一次；這裡一人一天一則，
 * 不看 resolved_at。查詢與寫入之間有競態（兩分頁同時建單可能多一則），取捨同 logSystemAlertOnce。
 */
export async function alertRepeatedCheckout(
  client: any,
  userId: string,
  tradeNo: string,
): Promise<void> {
  const logFailure = (stage: string, error: unknown) =>
    console.error(
      `[${REPEATED_CHECKOUT_SOURCE}] ${stage}失敗`,
      tradeNo,
      (error as { message?: string })?.message ?? error,
    );
  try {
    // failed（銀行拒絕）不算：會員已看到原因，不是「沒有結果」。
    const { count, error: countError } = await client.from('payment_orders')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .in('status', ['pending', 'expired'])
      .is('payuni_response', null)
      .gt('created_at', new Date(Date.now() - REPEATED_CHECKOUT_WINDOW_MS).toISOString())
      .abortSignal(AbortSignal.timeout(COUNT_TIMEOUT_MS));
    if (countError) return logFailure('計數', countError);
    if ((count ?? 0) < REPEATED_CHECKOUT_THRESHOLD) return;

    const twDay = twDayOf();
    const { data: existing, error: dedupeError } = await client.from('system_alerts')
      .select('id')
      .eq('source', REPEATED_CHECKOUT_SOURCE)
      .eq('context->>user_id', userId)
      .eq('context->>tw_day', twDay)
      .limit(1)
      .abortSignal(AbortSignal.timeout(DEDUPE_TIMEOUT_MS));
    // 查不到就照寫：多一則重複好過漏掉。
    if (dedupeError) logFailure('去重查詢', dedupeError);
    else if (existing?.length) return;

    const { error: insertError } = await client.from('system_alerts')
      .insert({
        source: REPEATED_CHECKOUT_SOURCE,
        severity: 'error',
        message: repeatedCheckoutMessage(tradeNo, count),
        context: { user_id: userId, tw_day: twDay, tradeNo, order_count: count },
      })
      .abortSignal(AbortSignal.timeout(INSERT_TIMEOUT_MS));
    if (insertError) logFailure('告警寫入', insertError);
  } catch (e) {
    logFailure('告警', e);
  }
}
