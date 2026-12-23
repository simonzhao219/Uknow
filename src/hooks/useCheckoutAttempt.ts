export function useCheckoutAttempt(_userId: string | null) {
  return {
    hasUnfinishedAttempt: false,
    beginAttempt: (_userId: string | null | undefined, _tradeNo: unknown): void => {},
  };
}
