import { deepSeekFormat, loadDeepSeekCounter } from '../llm/deepseek-input';
import type { RequestMeter } from '../llm/types';
import { requestBudget } from '../core/context/request-budget';

// Подбор и контроль по 18 парам запрос/usage в отчёте 172. При смене
// кодировки меньший резерв требует повторной сверки.
const calibrated: Record<string, number> = { 'v4.1-314113f8-max-1': 256 };
export async function mainInputMeter(model: string, window: number) {
  const margin = calibrated[deepSeekFormat];
  if (!margin || window < 32768) return;
  const factory = await loadDeepSeekCounter(model);
  if (!factory) return;
  return (): RequestMeter => {
    const budget = requestBudget(factory(), { plain: margin, schemas: margin, results: margin });
    return (request) => budget(request).input;
  };
}
