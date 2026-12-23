// @vitest-environment jsdom
//
// 登出與換帳號時清本機「屬於某個帳號」的狀態（R3 §1.3 P2-2、P2-3）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { resetAnalytics } = vi.hoisted(() => ({ resetAnalytics: vi.fn() }));
vi.mock('./analytics/analyticsRuntime', () => ({ resetAnalytics }));

import { clearAccountLocalState } from './clearAccountLocalState';

beforeEach(() => {
  resetAnalytics.mockClear();
  localStorage.clear();
  sessionStorage.clear();
});

describe('clearAccountLocalState', () => {
  it('清掉提領銀行帳號、待付款個資與升版前殘留鍵', () => {
    for (const k of ['withdrawalBankData', 'pendingUser', 'user', 'pendingSession']) {
      localStorage.setItem(k, '{"x":1}');
    }
    clearAccountLocalState();
    for (const k of ['withdrawalBankData', 'pendingUser', 'user', 'pendingSession']) {
      expect(localStorage.getItem(k)).toBeNull();
    }
  });

  it('清掉未完成的付款嘗試，下一位使用者不會看到提示', () => {
    localStorage.setItem('uknow:checkout-attempt', '{"userId":"u1"}');
    clearAccountLocalState();
    expect(localStorage.getItem('uknow:checkout-attempt')).toBeNull();
  });

  it('不清與帳號無關的偏好與訪客帶進來的推薦碼', () => {
    localStorage.setItem('homeViewMode', 'photo');
    localStorage.setItem('pending_referral_code', 'ABC123');
    clearAccountLocalState();
    expect(localStorage.getItem('homeViewMode')).toBe('photo');
    expect(localStorage.getItem('pending_referral_code')).toBe('ABC123');
  });
});

describe('clearAccountLocalState 與監控身分', () => {
  it('同時重置 analytics 匿名身分（登出、換帳號、無效 session 共用這一處）', () => {
    clearAccountLocalState();
    expect(resetAnalytics).toHaveBeenCalledTimes(1);
  });
});
