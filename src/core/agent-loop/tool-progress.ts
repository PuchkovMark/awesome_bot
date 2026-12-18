import { createHash } from 'node:crypto';
import type { LlmToolCall } from '../../llm/types';
import type { CalculationResult } from './types';

// Идентификатор назначает модель. Для повторов важны сама операция и версия
// доступных ей данных. Ключи объектов упорядочиваем, порядок массивов значим.
function normalized(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((k) => [k, value[k]]),
          )
        : value,
    );
  } catch {
    // Невалидные аргументы проверит сам инструмент. Их повтор тоже учитываем.
    return text;
  }
}

export function operationKey(call: LlmToolCall, version?: string | number): string {
  const args = normalized(call.arguments);
  return createHash('sha256')
    .update(JSON.stringify([version, call.name, args]))
    .digest('hex');
}

/** Один экземпляр на цикл. Не переносим данные и ключи между обращениями. */
export function toolProgress() {
  const seen = new Set<string>();
  let previous: string | undefined;
  let revision: string | number | undefined;
  let series = 0;
  return {
    advance(calls: readonly LlmToolCall[], version?: string | number) {
      const before = seen.size;
      for (const call of calls) seen.add(operationKey(call, version));
      return before !== seen.size;
    },
    calculations(results: readonly CalculationResult[], size: number, version?: string | number) {
      // Смешанную порцию или любое чтение нельзя считать повтором вычисления.
      if (
        !results.length ||
        results.length !== size ||
        results.some((r) => r.outcome !== results[0]!.outcome)
      ) {
        series = 0;
        return;
      }
      const key =
        results[0]!.outcome === 'failed'
          ? 'failed'
          : createHash('sha256')
              .update(JSON.stringify(results.map((r) => normalized(r.text))))
              .digest('hex');
      series = key === previous && revision === version ? series + 1 : 1;
      previous = key;
      revision = version;
    },
    advice(currentVersion?: () => string | number) {
      if (series < 2 || revision !== currentVersion?.()) return;
      const reason =
        previous === 'failed'
          ? 'Вычисления подряд завершаются ошибкой.'
          : 'Вычисления подряд дают одинаковый результат.';
      const final = series >= 3;
      const instruction = final
        ? 'Дальнейших вычислений в этом ходе не будет. Сообщи только подтверждённое, укажи, что проверить не удалось.'
        : 'Смени способ решения или дай ответ по имеющимся данным. Проверяй только условия автора.';
      return { final, text: '\n' + reason + ' ' + instruction };
    },
  };
}
