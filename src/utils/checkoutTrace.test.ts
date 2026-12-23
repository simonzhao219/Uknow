// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECKOUT_ATTEMPT_KEY,
  CHECKOUT_ATTEMPT_TTL_MS,
  clearCheckoutAttempt,
  readCheckoutAttempt,
  saveCheckoutAttempt,
  sendCheckoutEvent,
} from './checkoutTrace';

const TRADE = '20261223172100ABC123';

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('sendCheckoutEvent', () => {
  it('以純字串送到 /payuni/checkout-event，只帶單號與步驟', () => {
    const beacon = vi.fn((_url: string, _body: string) => true);
    sendCheckoutEvent(TRADE, 'submit', beacon);
    expect(beacon).toHaveBeenCalledTimes(1);
    const [url, body] = beacon.mock.calls[0];
    expect(url).toMatch(/\/functions\/v1\/api\/payuni\/checkout-event$/);
    expect(typeof body).toBe('string');
    expect(JSON.parse(body)).toEqual({ tradeNo: TRADE, step: 'submit' });
  });

  it('預設使用 navigator.sendBeacon，且以 navigator 為 this 呼叫', () => {
    const seen: unknown[] = [];
    const nav = {
      sendBeacon(this: unknown) {
        seen.push(this);
        return true;
      },
    };
    vi.stubGlobal('navigator', nav);
    sendCheckoutEvent(TRADE, 'leave');
    expect(seen).toEqual([nav]);
  });

  it('beacon 擲錯或瀏覽器不支援時不擲錯', () => {
    const boom = vi.fn(() => {
      throw new Error('blocked');
    });
    expect(() => sendCheckoutEvent(TRADE, 'submit', boom)).not.toThrow();
    expect(boom).toHaveBeenCalledTimes(1);
    vi.stubGlobal('navigator', {});
    expect(() => sendCheckoutEvent(TRADE, 'submit')).not.toThrow();
  });
});

describe('付款嘗試紀錄', () => {
  it('寫入後同一會員讀得到，別的會員讀不到', () => {
    saveCheckoutAttempt('u1', TRADE);
    expect(readCheckoutAttempt('u1')?.tradeNo).toBe(TRADE);
    expect(readCheckoutAttempt('u2')).toBeNull();
  });

  it('滿 24 小時後視為沒有紀錄', () => {
    vi.useFakeTimers();
    saveCheckoutAttempt('u1', TRADE);
    vi.advanceTimersByTime(CHECKOUT_ATTEMPT_TTL_MS - 1000);
    expect(readCheckoutAttempt('u1')).not.toBeNull();
    vi.advanceTimersByTime(2000);
    expect(readCheckoutAttempt('u1')).toBeNull();
  });

  it('清除後讀不到', () => {
    saveCheckoutAttempt('u1', TRADE);
    expect(localStorage.getItem(CHECKOUT_ATTEMPT_KEY)).not.toBeNull();
    clearCheckoutAttempt();
    expect(localStorage.getItem(CHECKOUT_ATTEMPT_KEY)).toBeNull();
  });

  it('內容毀損或 localStorage 擲錯時當作沒有紀錄，不擲錯', () => {
    saveCheckoutAttempt('u1', TRADE);
    expect(readCheckoutAttempt('u1')).not.toBeNull();
    for (const raw of [
      'not json',
      'null',
      '{"userId":"u1"}',
      '{"userId":"u1","tradeNo":1,"at":1}',
    ]) {
      localStorage.setItem(CHECKOUT_ATTEMPT_KEY, raw);
      expect(readCheckoutAttempt('u1')).toBeNull();
    }
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new Error('denied');
      });
    }
    expect(() => saveCheckoutAttempt('u1', TRADE)).not.toThrow();
    expect(readCheckoutAttempt('u1')).toBeNull();
    expect(() => clearCheckoutAttempt()).not.toThrow();
  });
});
