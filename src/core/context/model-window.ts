/** Общий предел включает вход, рассуждения, параметры инструментов и видимый ответ. */
export const deepSeekWindow = {
  window: 1_000_000,
  maxOutput: 384_000,
} as const;

export function fitModelWindow(options: {
  window: number;
  input: number;
  maxInput?: number;
  maxOutput: number;
  requestedOutput: number;
  remaining?: number;
}): number {
  const {
    window,
    input,
    maxInput = window,
    maxOutput,
    requestedOutput,
    remaining = window,
  } = options;
  if (
    input > maxInput ||
    ![window, input, maxInput, maxOutput, requestedOutput, remaining].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    return 0;
  return Math.max(0, Math.min(maxOutput, requestedOutput, Math.min(window, remaining) - input));
}
