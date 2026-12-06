import { fireEvent, waitFor } from '@testing-library/react';

// Radix 的 DismissableLayer 在對話框掛載後分兩步就緒：effect 把 layer 登記進 context，
// 再由 dispatchUpdate 觸發一次重繪，handler 的 isHighestLayer 判斷才成立。findByRole 在
// DOM 插入時就會解析，負載下可能落在這兩步之間，此時送出的 Esc 會被靜默吞掉，而 DOM 上
// 沒有可觀察的就緒訊號。所以不賭時序：反覆送 Esc，直到「確實生效」為止。
//
// isDone 必須是「Esc 已被處理」的可觀察結果（對話框消失、onOpenChange／cancel 被呼叫）。
// 它在每次重送前先檢查，所以已生效就不會再送——不會重複觸發 handler。
export async function pressEscapeUntil(target: Element, isDone: () => boolean): Promise<void> {
  await waitFor(() => {
    if (!isDone()) fireEvent.keyDown(target, { key: 'Escape' });
    if (!isDone()) throw new Error('Esc 尚未生效（Radix 層還沒就緒）');
  });
}

// 最常見的情形：Esc 要讓這個 Radix 層從 DOM 消失。
export function closeWithEscape(target: Element): Promise<void> {
  return pressEscapeUntil(target, () => !target.isConnected);
}
