import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readCheckoutAttempt,
  saveCheckoutAttempt,
  sendCheckoutEvent,
} from '../utils/checkoutTrace';

/**
 * 結帳頁的付款嘗試：送 submit／leave／back 三個事件，並回報「有沒有還沒結果的嘗試」供提示用。
 *
 * 「回到結帳頁」有兩條路，都要接：由上一頁快取（bfcache）還原——元件沒有重新掛載，只有 pageshow
 * 且 persisted；以及重新載入或重開網站——掛載時讀到紀錄。
 *
 * 用 pagehide，不用 beforeunload／unload：後兩者會讓 Safari 不把頁面放進 bfcache。
 *
 * @param userId 目前登入的會員；身分未確定前傳 null，不判斷。
 */
export function useCheckoutAttempt(userId: string | null) {
  const [hasUnfinishedAttempt, setHasUnfinishedAttempt] = useState(false);
  const stopLeaveRef = useRef<(() => void) | null>(null);

  const stopLeave = useCallback(() => {
    stopLeaveRef.current?.();
    stopLeaveRef.current = null;
  }, []);

  useEffect(() => stopLeave, [stopLeave]);

  useEffect(() => {
    const checkReturn = () => {
      const attempt = userId ? readCheckoutAttempt(userId) : null;
      setHasUnfinishedAttempt(!!attempt);
      if (attempt) sendCheckoutEvent(attempt.tradeNo, 'back');
    };
    checkReturn();
    const onPageShow = (event: PageTransitionEvent) => {
      stopLeave();
      if (event.persisted) checkReturn();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [userId, stopLeave]);

  /** 送出付款表單前呼叫。不擲錯——呼叫端緊接著就要送出表單。 */
  const beginAttempt = useCallback(
    (attemptUserId: string | null | undefined, tradeNo: unknown) => {
      try {
        // 先移除上一張單的監聽：否則離開時會替舊單補一筆 leave。
        stopLeave();
        if (typeof tradeNo !== 'string' || !tradeNo) return;
        if (attemptUserId) saveCheckoutAttempt(attemptUserId, tradeNo);
        sendCheckoutEvent(tradeNo, 'submit');
        const onPageHide = () => {
          stopLeave();
          sendCheckoutEvent(tradeNo, 'leave');
        };
        window.addEventListener('pagehide', onPageHide);
        stopLeaveRef.current = () => window.removeEventListener('pagehide', onPageHide);
      } catch {
        // 診斷紀錄出任何錯都不能擋住付款。
      }
    },
    [stopLeave],
  );

  return { hasUnfinishedAttempt, beginAttempt };
}
