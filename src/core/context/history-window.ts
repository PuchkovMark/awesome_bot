import { estimateRequestInput } from './budget';
import type { LlmRequest } from '../../llm/types';

type Row = { line?: string; replyTo?: string };
export function withoutLinks(row: Row | null) {
  return row ? { ...row, line: undefined, replyTo: undefined } : row;
}

// Связь с выбранной репликой важнее позднего несвязанного разговора.
// Отсекаем только историю. Последующие сообщения инструментов остаются на месте.
function render(request: LlmRequest, history: readonly Row[], reply: Row | null, pin: boolean) {
  const latest = request.messages[0];
  if (latest?.role !== 'user') return () => request;
  const data = JSON.parse(latest.text);
  const selected = new Set<Row>();
  let link = pin ? reply?.replyTo : undefined;
  for (let i = history.length - 1; i >= 0 && link && selected.size < 3; i--) {
    const row = history[i]!;
    if (row.line === link) {
      selected.add(row);
      link = row.replyTo;
    }
  }
  return (count: number) => {
    const rows = history.filter((row, i) => selected.has(row) || i >= history.length - count);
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
    return { ...request, messages: [{ ...latest, text }, ...request.messages.slice(1)] };
  };
}

export function withRecentHistory(
  request: LlmRequest,
  history: readonly Row[] | undefined,
  reply: Row | null,
  limit: number,
  pin = true,
) {
  if (!history?.length || request.messages[0]?.role !== 'user') return request;
  const candidate = render(request, history, reply, pin);
  const all = candidate(history.length);
  if (estimateRequestInput(all) <= limit) return all;
  let result = candidate(0);
  if (estimateRequestInput(result) > limit) return pin ? withoutHistory(request, false) : result;
  let low = 1,
    high = history.length - 1;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const next = candidate(count);
    if (estimateRequestInput(next) <= limit) {
      result = next;
      low = count + 1;
    } else high = count - 1;
  }
  return result;
}

function groupData(request: LlmRequest) {
  const first = request.messages[0];
  if (first?.role !== 'user' || !first.text.startsWith('{')) return;
  const data = JSON.parse(first.text) as { history?: Row[]; reply: Row | null };
  if (data.history?.length) return data;
}
export function withoutHistory(request: LlmRequest, pin = true) {
  const data = groupData(request);
  return data ? render(request, data.history!, data.reply, pin)(0) : request;
}
export function fitHistory(request: LlmRequest, limit: number, pin = true) {
  if (estimateRequestInput(request) <= limit) return request;
  const data = groupData(request);
  return data ? withRecentHistory(request, data.history, data.reply, limit, pin) : request;
}
