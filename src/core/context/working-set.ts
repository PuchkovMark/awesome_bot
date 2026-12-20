import type { LlmRequest, LlmToolDescription } from '../../llm/types';

const pageSize = 1200;
const maxBytes = 8 * 1048576;
type Page = { ref: string; source: string; text: string; selection?: string };
export const readMaterial: LlmToolDescription = {
  name: 'read_material',
  description:
    'Перечитать часть уже выданного результата или оставить только точные выдержки для ответа. Укажи ref, затем offset с 0 или quotes. Выборка не означает проверку всего источника.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['ref'],
    properties: {
      ref: { type: 'string' },
      offset: { type: 'integer', minimum: 0 },
      quotes: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 6 },
    },
  },
};

/** Живёт ровно один вызов очереди. Ссылки и права остаются у исходных инструментов. */
export function workingSet(current: () => boolean) {
  const pages = new Map<string, Page>(),
    reverse = new Map<string, Page>();
  let bytes = 0;
  function observe(source: string, text: string) {
    if (!current()) return;
    const size = Buffer.byteLength(text);
    if (size < 1600 || pages.size >= 64 || bytes + size > maxBytes) return;
    const duplicate = reverse.get(text);
    if (duplicate) return duplicate.ref;
    const page = { ref: 'm' + (pages.size + 1), source, text };
    bytes += size;
    pages.set(page.ref, page);
    reverse.set(text, page);
    return page.ref;
  }
  function read(args: string) {
    if (!current() || args.length > 8192) return;
    try {
      const data = JSON.parse(args);
      if (
        !data ||
        typeof data.ref !== 'string' ||
        !Object.keys(data).every((k) => ['ref', 'quotes', 'offset'].includes(k))
      )
        return;
      const page = pages.get(data.ref);
      if (!page) return;
      const { ref, source, text } = page;
      if (data.quotes !== undefined) {
        const quotes: unknown = data.quotes;
        if (
          data.offset !== undefined ||
          !Array.isArray(quotes) ||
          !quotes.length ||
          quotes.length > 6 ||
          !quotes.every(
            (q) => typeof q === 'string' && q.trim() && q.length <= 480 && containsQuote(text, q),
          )
        )
          return;
        const selected = JSON.stringify({
          ref,
          source,
          partial: true,
          quotes: [...new Set(quotes)],
        });
        if (Buffer.byteLength(selected) > 4096) return;
        page.selection = selected;
        return JSON.stringify({ ref, selected: true, partial: true });
      }
      const offset = data.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= text.length) return;
      const end = offset + pageSize;
      return JSON.stringify({
        ref,
        source,
        offset,
        length: text.length,
        excerpt: text.slice(offset, end),
        more: end < text.length,
        partial: true,
      });
    } catch {
      return;
    }
  }
  function select(text: string) {
    return reverse.get(text)?.selection ?? text;
  }
  function project(request: LlmRequest): LlmRequest {
    if (!pages.size || !current()) return request;
    const shown = new Set<string>();
    const messages = request.messages.map((m) => {
      if (m.role !== 'tool') return m;
      const page = reverse.get(m.text);
      if (!page) return m;
      if (shown.has(page.ref)) return { ...m, text: JSON.stringify({ sameAs: page.ref }) };
      shown.add(page.ref);
      return {
        ...m,
        text:
          page.selection ??
          JSON.stringify({ ref: page.ref, source: page.source, data: parse(m.text) }),
      };
    });
    return { ...request, messages };
  }
  return { observe, read, select, project, available: () => pages.size > 0 && current() };
}
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Проверяем в отдельном поле оригинала. Склейка двух страниц не образует цитату. */
export function containsQuote(
  text: string,
  quote: string,
  check?: (field: string, index: number) => boolean,
): boolean {
  if (!quote.trim()) return false;
  function contains(value: unknown): boolean {
    if (typeof value !== 'string')
      return value !== null && typeof value === 'object' && Object.values(value).some(contains);
    if (!check) return value.includes(quote);
    for (let i = value.indexOf(quote); i >= 0; i = value.indexOf(quote, i + 1)) {
      if (check(value, i)) return true;
    }
    return false;
  }
  try {
    return contains(JSON.parse(text));
  } catch {
    return contains(text);
  }
}
