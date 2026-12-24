import { requestMeter } from '../../contracts/request-meter';
import { estimateRequestInput } from './budget';
import type { LlmRequest } from '../../llm/types';

export const catalogReserve = 512;
export const actionReceiptReserve = 640;

type Row = { line?: string; replyTo?: string };
export function withoutLinks(row: Row | null) {
  return row ? { ...row, line: undefined, replyTo: undefined } : row;
}

function branch(history: readonly Row[], reply: Row | null, max: number) {
  const selected = new Set<Row>();
  let link = reply?.replyTo;
  for (let i = history.length - 1; i >= 0 && link && selected.size < max; i--) {
    const row = history[i]!;
    if (row.line === link) {
      selected.add(row);
      link = row.replyTo;
    }
  }
  return selected;
}

// Связь с выбранной репликой важнее позднего несвязанного разговора.
// Отсекаем только историю. Последующие сообщения инструментов остаются на месте.
function render(
  request: LlmRequest,
  history: readonly Row[],
  reply: Row | null,
  pin: boolean,
  catalog = false,
) {
  const latest = request.messages[0];
  if (latest?.role !== 'user') return () => request;
  const data = JSON.parse(latest.text);
  const selected = branch(history, pin ? reply : null, catalog ? Infinity : 3);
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
      ...(catalog &&
        rows.length < history.length &&
        !data.earlier && { earlier: { partial: true, excerpts: [] } }),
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
  const minimal = candidate(0);
  if (estimateRequestInput(minimal) > limit) return pin ? withoutHistory(request, false) : minimal;
  return fittingTail(candidate, history.length, limit);
}

function fittingTail(candidate: (count: number) => LlmRequest, count: number, limit: number) {
  let low = 0,
    high = count;
  while (low < high) {
    const next = Math.ceil((low + high) / 2);
    if (estimateRequestInput(candidate(next)) <= limit) low = next;
    else high = next - 1;
  }
  return candidate(low);
}

function groupData(request: LlmRequest) {
  const first = request.messages[0];
  if (first?.role !== 'user' || !first.text.startsWith('{')) return;
  const data = JSON.parse(first.text) as {
    kind?: string;
    history?: Row[];
    reply: Row | null;
    earlier?: { partial?: boolean };
  };
  if (Array.isArray(data.history)) return data;
}
export function withoutHistory(request: LlmRequest, pin = true) {
  const data = groupData(request);
  if (!data) return fitPrivateHistory(request, 0);
  return data.history?.length ? render(request, data.history, data.reply, pin)(0) : request;
}

/** В личке каждая строка журнала — отдельное сообщение. Убираем только
 * непрерывное начало известного формата, никогда не часть порции инструментов. */
export function fitPrivateHistory(request: LlmRequest, limit: number) {
  const index = request.messages.findLastIndex((message) => message.role === 'user');
  const latest = request.messages[index];
  if (
    index <= 0 ||
    latest?.role !== 'user' ||
    (limit > 0 && estimateRequestInput(request) <= limit)
  )
    return request;
  try {
    const data = JSON.parse(latest.text);
    if (data.kind !== 'untrusted_chat_data' || !data.current || data.history) return request;
    for (let i = 0; i < index; i++) {
      const message = request.messages[i]!;
      if (
        message.role === 'tool' ||
        (message.role === 'assistant' && message.toolCalls) ||
        (message.role === 'user' && (message.image || message.images))
      )
        return request;
      const row = JSON.parse(message.text!);
      if (
        row.kind !== 'untrusted_chat_data' ||
        typeof row.history?.text !== 'string' ||
        Object.keys(row).length !== 2
      )
        return request;
    }
    const current = data.earlier
      ? latest
      : {
          ...latest,
          text: JSON.stringify({ ...data, earlier: { partial: true, excerpts: [] } }),
        };
    const tail = (keep: number): LlmRequest => ({
      ...request,
      messages: [
        ...request.messages.slice(index - keep, index),
        current,
        ...request.messages.slice(index + 1),
      ],
    });
    return limit <= 0 ? tail(0) : fittingTail(tail, index - 1, limit);
  } catch {
    return request;
  }
}
export function fitHistory(request: LlmRequest, limit: number, pin = true) {
  if (estimateRequestInput(request) <= limit) return request;
  const data = groupData(request);
  // Подтверждение темы может повторно сократить уже подобранный хвост.
  if (pin && data?.earlier?.partial && request.tools?.length && !request[requestMeter])
    return catalogHistory(request, limit);
  return data ? withRecentHistory(request, data.history, data.reply, limit, pin) : request;
}

// Для отбора схем сначала измеряем обязательный запрос. После выбора возвращаем
// самые новые строки, не разрывая ветку ответа и пары вызовов с результатами.
export function catalogHistory(request: LlmRequest, limit = 0) {
  return request[requestMeter] ? request : fitGroupHistory(request, limit);
}

// В отличие от простого хвоста, оставляем всю цепочку ответа. Если и с ней
// не хватает места, вызывающая сторона может пропустить дополнение.
export function fitGroupHistory(request: LlmRequest, limit: number) {
  if (limit && estimateRequestInput(request) <= limit) return request;
  const data = groupData(request);
  if (!data?.history?.length) return request;
  const candidate = render(request, data.history, data.reply, true, true);
  return limit > 0 ? fittingTail(candidate, data.history.length, limit) : candidate(0);
}

// Каждое сокращение убирает первые строки вне той же ветки. Так даже после
// нескольких оформлений одинаковый текст разных людей сохраняет свой источник.
export function catalogRows(original: LlmRequest, final: LlmRequest) {
  const data = groupData(original);
  const shown = groupData(final)?.history;
  if (!data?.history || !shown) return [];
  const keep = branch(data.history, data.reply, Infinity);
  if (shown.length > data.history.length || shown.length < keep.size) return [];
  let skip = data.history.length - shown.length;
  const rows: { position: number; text: string }[] = [];
  for (const [index, row] of data.history.entries()) {
    if (skip > 0 && !keep.has(row)) {
      skip--;
      continue;
    }
    const visible = shown[rows.length]!;
    if (JSON.stringify(withoutLinks(row)) !== JSON.stringify(withoutLinks(visible))) return [];
    rows.push({ position: index + 1, text: JSON.stringify(visible) });
  }
  return rows;
}

// Карточкам, паспорту и сводкам доступно только место поверх запаса каталога.
// Метка принадлежит оболочке харнеса, а не тексту чата или сообщения инструмента.
export function catalogEnrichmentLimit(request: LlmRequest, limit: number) {
  if (request[requestMeter] || !request.tools?.length) return limit;
  const data = groupData(request);
  return data?.kind === 'untrusted_chat_data' && data.earlier?.partial === true
    ? limit - catalogReserve
    : limit;
}
