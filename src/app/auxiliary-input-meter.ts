import { hy4Model, hy4Format, hy4Window, loadHy4Counter } from '../llm/hy4-input';
import { prepareRequest } from '../llm/validation';
import type { LlmRequest } from '../llm/types';
import type { HelperWindow } from '../core/agent-loop/delegation-context';

/** Версия сериализации связана с prepareRequest, без режима thinking основного клиента. */
export const auxiliaryFormat = 'opencode-go/openai/chat-completions/1';

export interface AuxiliaryCalibration {
  readonly model: string;
  readonly format: string;
  readonly window: number;
  readonly maxOutput: number;
  readonly count: (wireBody: string) => number;
  readonly margin: number;
  /** Независимая от подбора запаса выборка, включая схемы и результаты чтения. */
  readonly validation: readonly { request: LlmRequest; input: number }[];
}

export type DelegationSettings =
  | 'direct'
  | 'baseline'
  | 'trial'
  | {
      readonly mode: 'trial';
      readonly calibration: AuxiliaryCalibration;
    };
export type DelegationPolicy =
  | { readonly mode: 'baseline' | 'direct' }
  | { readonly mode: 'trial'; readonly profile: HelperWindow };

const positive = (x: number) => Number.isSafeInteger(x) && x > 0;
const haiku = 'claude-haiku-5-5';

/** Оценка по токенам разрешена только в подтверждённом диапазоне формата. */
export function auxiliaryInputMeter(
  model: typeof hy4Model,
  calibration?: AuxiliaryCalibration,
): HelperWindow & { model: typeof hy4Model; maxInput: number };
export function auxiliaryInputMeter(
  model: string,
  calibration?: AuxiliaryCalibration,
): HelperWindow;
export function auxiliaryInputMeter(
  model: string,
  calibration?: AuxiliaryCalibration,
): HelperWindow {
  const serialized = (request: LlmRequest) => prepareRequest(request, model).body;
  const hy4 = model === hy4Model;
  const form = (r: LlmRequest) =>
    r.messages.some((m) => m.role === 'tool') ? 'results' : r.tools?.length ? 'schemas' : 'plain';
  const limits = new Map<string, number>();
  function validated(c: AuxiliaryCalibration) {
    if (
      (!hy4 && model !== haiku) ||
      c.model !== model ||
      c.format !== (hy4 ? hy4Format : auxiliaryFormat) ||
      !positive(c.window) ||
      !positive(c.maxOutput) ||
      !Number.isSafeInteger(c.margin) ||
      c.margin < 0
    )
      return 0;
    let largest = 0;
    const forms = new Set<string>();
    for (const { request, input } of c.validation) {
      const estimated = c.count(serialized(request));
      if (!positive(input) || !positive(estimated) || estimated + c.margin < input) return 0;
      const key = form(request);
      forms.add(key);
      limits.set(key, Math.max(limits.get(key) ?? 0, input));
      largest = Math.max(largest, input);
    }
    return forms.size === 3 ? largest : 0;
  }
  let range = 0;
  if (calibration) {
    try {
      range = validated(calibration);
    } catch {
      /* Остаётся консервативная оценка. */
    }
  }
  const fallback = hy4
    ? hy4Window
    : model === haiku
      ? { window: 72_192, maxOutput: 8192 }
      : { window: 3200, maxOutput: 640 };
  const window = Math.min(
    hy4 ? hy4Window.window : range ? 1_000_000 : fallback.window,
    positive(calibration?.window ?? 0) ? calibration!.window : Infinity,
  );
  const maxOutput = Math.min(
    hy4 ? hy4Window.maxOutput : range ? 128_000 : fallback.maxOutput,
    positive(calibration?.maxOutput ?? 0) ? calibration!.maxOutput : Infinity,
  );
  const measure = (request: LlmRequest) => {
    const body = serialized(request);
    if (calibration && range && !request.reasoningEffort) {
      try {
        const input = calibration.count(body) + calibration.margin;
        if (
          positive(input) &&
          input > calibration.margin &&
          input <= (hy4 ? (limits.get(form(request)) ?? 0) : range)
        )
          return { input, method: 'local' as const };
      } catch {
        /* Ошибка измерителя закрывает расширение. */
      }
    }
    if (hy4) {
      // В схему провайдера добавляется инструкция, в ответы инструментов — разметка.
      const margin = 512 + request.messages.length * 32;
      return {
        input: Buffer.byteLength(body) + margin,
        method: 'bytes' as const,
        reason: !calibration ? 'uncalibrated' : range ? 'outside_calibration' : 'unsupported',
      };
    }
    return { input: Buffer.byteLength(body) + 256, method: 'bytes' as const };
  };
  if (hy4)
    return {
      model,
      maxInput: Math.min(window, hy4Window.maxInput),
      window,
      maxOutput,
      fallback,
      measure,
    };
  return { window, maxOutput, fallback, measure };
}

/** Момент запуска фона можно оценить до калибровки. Бюджет и допуск по-прежнему проверяет measure. */
export async function hy4RecapWindow() {
  const count = await loadHy4Counter();
  return {
    ...auxiliaryInputMeter(hy4Model),
    reasoningEffort: 'none' as const,
    estimate(request: LlmRequest) {
      if (!count) return;
      try {
        return count(prepareRequest(request, hy4Model).body);
      } catch {
        return;
      }
    },
  };
}

export function delegationPolicy(model: string, settings: DelegationSettings): DelegationPolicy {
  if (settings === 'direct' || settings === 'baseline') return { mode: settings };
  return {
    mode: 'trial',
    profile: auxiliaryInputMeter(model, settings === 'trial' ? undefined : settings.calibration),
  };
}
