import { estimateRequestInput } from '../core/context/budget';
import type { LlmRequest } from '../llm/types';

type Row = { line?: string; replyTo?: string };

export function withoutLinks(row: Row | null) {
  if (!row) return row;
  return { ...row, line: undefined, replyTo: undefined };
}

// Сначала оплачены вопрос, цитата, результаты чтений и схемы. В остаток бюджета
// возвращаем хвост исходной истории без перенумерации и без ссылок за его границы.
export function withRecentHistory(
  request: LlmRequest,
  history: readonly Row[] | undefined,
  reply: Row | null,
  limit: number,
): LlmRequest {
  const latest = request.messages[0];
  if (!history?.length || latest?.role !== 'user' || !latest.text) return request;
  const data = JSON.parse(latest.text);
  const render = (count: number): LlmRequest => {
    const rows = history.slice(-count);
    const visible = reply ? [...rows, reply] : rows;
    const lines = new Set(visible.map((row) => row.line));
    const parents = new Set(visible.map((row) => row.replyTo));
    const clean = (row: Row) => ({
      ...row,
      line: parents.has(row.line) ? row.line : undefined,
      replyTo: lines.has(row.replyTo) ? row.replyTo : undefined,
    });
    const text = JSON.stringify({
      ...data,
      history: rows.map(clean),
      reply: reply && clean(reply),
    });
    return { ...request, messages: [{ ...latest, text }] };
  };
  let result = request;
  let low = 1,
    high = history.length;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const candidate = render(count);
    if (estimateRequestInput(candidate) <= limit) {
      result = candidate;
      low = count + 1;
    } else high = count - 1;
  }
  return result;
}

// Скрипт может вернуть одну строку без её родителя. Его ref тогда нельзя
// переносить в следующий запрос даже косвенно, через поле replyTo.
export function keepReturnedLinks(text: string) {
  if (!text.includes('"replyTo"')) return text;
  const refs = new Set<string>();
  const result = JSON.parse(text, (key, value: unknown) => {
    if (key === 'ref' && typeof value === 'string') refs.add(value);
    return value;
  });
  return JSON.stringify(result, (key, value: unknown) =>
    key === 'replyTo' &&
    typeof value === 'string' &&
    /^ref_[0-9a-f]{18}$/.test(value) &&
    !refs.has(value)
      ? undefined
      : value,
  );
}
