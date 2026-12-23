// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECKOUT_ATTEMPT_TTL_MS,
  clearCheckoutAttempt,
  readCheckoutAttempt,
  saveCheckoutAttempt,
} from '../utils/checkoutTrace';
import { useCheckoutAttempt } from './useCheckoutAttempt';

const T1 = '20261223172100AAAAAA';
const T2 = '20261223172200BBBBBB';

let sent: string[] = [];
const beacon = vi.fn((_url: string, body: string) => {
  const { tradeNo, step } = JSON.parse(body);
  sent.push(`${step}:${tradeNo}`);
  return true;
});

const pagehide = () => act(() => void window.dispatchEvent(new Event('pagehide')));
const pageshow = (persisted: boolean) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  });

beforeEach(() => {
  sent = [];
  localStorage.clear();
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beacon });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'sendBeacon');
});

describe('useCheckoutAttempt', () => {
  it('開始付款時記下嘗試並送 submit，離開頁面時送一次 leave', () => {
    const { result } = renderHook(() => useCheckoutAttempt('u1'));
    expect(result.current.hasUnfinishedAttempt).toBe(false);
    pagehide();
    expect(sent).toEqual([]);
    act(() => result.current.beginAttempt('u1', T1));
    expect(sent).toEqual([`submit:${T1}`]);
    expect(readCheckoutAttempt('u1')?.tradeNo).toBe(T1);
    pagehide();
    pagehide();
    expect(sent).toEqual([`submit:${T1}`, `leave:${T1}`]);
  });

  it('連續兩次付款時，離開頁面只替最新那張單送 leave', () => {
    const { result } = renderHook(() => useCheckoutAttempt('u1'));
    act(() => result.current.beginAttempt('u1', T1));
    act(() => result.current.beginAttempt('u1', T2));
    pagehide();
    expect(sent).toEqual([`submit:${T1}`, `submit:${T2}`, `leave:${T2}`]);
  });

  it('由上一頁快取還原時送 back 並標示有未完成嘗試', () => {
    const { result } = renderHook(() => useCheckoutAttempt('u1'));
    act(() => result.current.beginAttempt('u1', T1));
    pagehide();
    pageshow(true);
    expect(sent.at(-1)).toBe(`back:${T1}`);
    expect(result.current.hasUnfinishedAttempt).toBe(true);
    pagehide();
    expect(sent.filter((s) => s.startsWith('leave'))).toHaveLength(1);
  });

  it('重新載入時讀到有效嘗試就送 back，會員身分確定後才判斷', () => {
    saveCheckoutAttempt('u1', T1);
    const { result, rerender } = renderHook(({ id }) => useCheckoutAttempt(id), {
      initialProps: { id: null as string | null },
    });
    expect(sent).toEqual([]);
    rerender({ id: 'u1' });
    expect(sent).toEqual([`back:${T1}`]);
    expect(result.current.hasUnfinishedAttempt).toBe(true);
  });

  it('不是快取還原的 pageshow 不送 back', () => {
    const { result } = renderHook(() => useCheckoutAttempt('u1'));
    act(() => result.current.beginAttempt('u1', T1));
    pageshow(false);
    expect(sent).toEqual([`submit:${T1}`]);
    expect(result.current.hasUnfinishedAttempt).toBe(false);
  });

  it('換帳號、過期或已進過結果頁時不送 back、不標示', () => {
    saveCheckoutAttempt('u1', T1);
    const other = renderHook(() => useCheckoutAttempt('u2'));
    expect(other.result.current.hasUnfinishedAttempt).toBe(false);
    other.unmount();

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + CHECKOUT_ATTEMPT_TTL_MS + 1000);
    const expired = renderHook(() => useCheckoutAttempt('u1'));
    expect(expired.result.current.hasUnfinishedAttempt).toBe(false);
    expired.unmount();
    vi.useRealTimers();

    const { result } = renderHook(() => useCheckoutAttempt('u1'));
    act(() => result.current.beginAttempt('u1', T2));
    pagehide();
    clearCheckoutAttempt();
    pageshow(true);
    expect(sent.filter((s) => s === `back:${T2}`)).toEqual([]);
    expect(result.current.hasUnfinishedAttempt).toBe(false);
    // 對照組：紀錄還在就會送。
    act(() => result.current.beginAttempt('u1', T2));
    pageshow(true);
    expect(sent.at(-1)).toBe(`back:${T2}`);
  });

  it('元件卸載後離開頁面不再送 leave', () => {
    const { result, unmount } = renderHook(() => useCheckoutAttempt('u1'));
    act(() => result.current.beginAttempt('u1', T1));
    expect(sent).toEqual([`submit:${T1}`]);
    unmount();
    window.dispatchEvent(new Event('pagehide'));
    expect(sent).toEqual([`submit:${T1}`]);
  });

  it('沒有會員 id 仍送事件；沒有單號就什麼都不做', () => {
    const { result } = renderHook(() => useCheckoutAttempt(null));
    act(() => result.current.beginAttempt(undefined, T1));
    expect(sent).toEqual([`submit:${T1}`]);
    act(() => result.current.beginAttempt('u1', undefined));
    expect(sent).toEqual([`submit:${T1}`]);
  });
});
