import type { DelegationIncompleteReason } from '../../contracts/reply-diagnostics';
import { containsQuote } from '../context/working-set';
export { containsQuote };
import type { LlmToolDescription } from '../../llm/types';

export interface Material {
  readonly ref: string;
  readonly text: string;
  readonly messageIds: readonly number[];
}

export interface Evidence {
  readonly ref: string;
  readonly quote: string;
}
export interface DelegateResult {
  readonly incompleteReason?: DelegationIncompleteReason;
  readonly status: 'complete' | 'incomplete' | 'unavailable' | 'cancelled' | 'limit';
  readonly answer: string;
  readonly citations: readonly string[];
  readonly gaps: readonly string[];
  readonly corrections?: readonly string[];
  readonly evidence?: readonly Evidence[];
  /** Только для внутренней проверки источников и чтения по временной ссылке. */
  readonly messageIds: readonly number[];
  readonly originals?: ReadonlyMap<string, Material>;
}

export function empty(
  status: DelegateResult['status'],
  messageIds: readonly number[] = [],
  gap?: string,
): DelegateResult {
  return { status, answer: '', citations: [], gaps: gap ? [gap] : [], messageIds };
}

export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function checkedResult(
  text: string,
  originals: ReadonlyMap<string, Material>,
  ids: readonly number[],
  expanded: boolean,
): DelegateResult {
  const invalid = (incompleteReason: DelegationIncompleteReason, gap: string): DelegateResult => ({
    ...empty('incomplete', ids, gap),
    incompleteReason,
  });
  try {
    // Допустима только одна замкнутая обёртка вокруг всего результата.
    // Не извлекаем фрагменты из прозы и не достраиваем оборванный ответ.
    const body = text.trim();
    const lines = body.startsWith('```') ? body.split(/\r?\n/u) : undefined;
    const wrapped =
      lines &&
      ['```', '```json'].includes(lines[0]!.trim().toLowerCase()) &&
      lines.at(-1) === '```';
    const value = JSON.parse(wrapped ? lines.slice(1, -1).join('\n') : body);
    if (
      !value ||
      typeof value.answer !== 'string' ||
      !value.answer.trim() ||
      !strings(value.citations) ||
      !strings(value.gaps) ||
      (value.corrections !== undefined && !strings(value.corrections))
    )
      return invalid('invalid_format', 'Нет пригодного вывода.');
    const citations = [...new Set<string>(value.citations)];
    if (
      citations.some((ref) => !originals.has(ref)) ||
      (expanded && originals.size && !citations.length)
    )
      return invalid('invalid_source', 'Не подтверждена ссылка на источник.');
    if (expanded) {
      for (const match of value.answer.matchAll(/\[\[(?:link|source|material):([^\]]+)\]\]/gu)) {
        if (!citations.some((ref) => containsQuote(originals.get(ref)!.text, match[1])))
          return invalid('invalid_source', 'Метка не выдана в указанном источнике.');
      }
    }
    if (value.evidence !== undefined && !Array.isArray(value.evidence))
      return invalid('invalid_quote', 'Нет точной выдержки.');
    const evidence: Evidence[] = [];
    for (const item of value.evidence ?? []) {
      if (
        !item ||
        typeof item.quote !== 'string' ||
        !citations.includes(item.ref) ||
        !containsQuote(originals.get(item.ref)!.text, item.quote)
      )
        return invalid('invalid_quote', 'Цитата расходится с оригиналом.');
      evidence.push({ ref: item.ref, quote: item.quote });
    }
    return {
      status: expanded && value.gaps.length ? 'incomplete' : 'complete',
      ...(expanded && value.gaps.length > 0 && { incompleteReason: 'reported_gap' as const }),
      answer: value.answer,
      citations,
      gaps: value.gaps,
      messageIds: ids,
      ...(expanded && { originals: new Map(citations.map((ref) => [ref, originals.get(ref)!])) }),
      ...(evidence.length && { evidence }),
      ...(value.corrections?.length && { corrections: value.corrections }),
    };
  } catch {
    return invalid('invalid_format', 'Ответ оборвался или не соответствует формату.');
  }
}

export const delegateEnvelopeBytes = 8192;
export function fitsToolEnvelope(callId: string, text: string, limit = 4096) {
  return (
    Buffer.byteLength(JSON.stringify({ role: 'tool', callId, text })) <=
    limit + Buffer.byteLength(JSON.stringify(callId))
  );
}

export const detailSchema: LlmToolDescription = {
  name: 'read_delegation',
  description:
    'Сверить подробности по details. Для оригинала укажи также source из citations. Продолжение по next.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['details'],
    properties: {
      details: { type: 'string' },
      source: { type: 'string' },
      start: { type: 'integer', minimum: 0 },
    },
  },
};

function fields(value: DelegateResult) {
  const { status, answer, citations, gaps, corrections, evidence } = value;
  return { status, answer, citations, gaps, corrections, evidence };
}

/** Учитывается внешняя сериализация, включая повторное экранирование JSON инструмента. */
export function delegateFeedback(
  callId: string,
  value: DelegateResult,
  limit = delegateEnvelopeBytes,
  baseline = false,
  branch?: number,
) {
  const details = !baseline && value.answer ? 'delegate:' + callId : undefined;
  const message = (body: unknown) => ({
    role: 'tool' as const,
    callId,
    text: JSON.stringify(body),
  });
  const fits = (body: unknown) => fitsToolEnvelope(callId, JSON.stringify(body), limit);
  const full = { ...fields(value), branch, details };
  if (fits(full)) return message(full);
  if (baseline)
    return message({
      status: 'incomplete',
      branch,
      gaps: ['Результат превысил допустимый размер.'],
    });
  const brief = {
    status: 'incomplete',
    branch,
    answer: '',
    details,
    gaps: ['Часть вывода доступна по ссылке.'],
    citations: [] as string[],
    corrections: [] as string[],
    evidence: [] as Evidence[],
  };
  if (!fits(brief))
    return message({ status: 'incomplete', branch, gaps: ['Слишком длинная ссылка.'] });
  function include<T>(out: T[], items: readonly T[]) {
    for (const item of items) {
      out.push(item);
      if (!fits(brief)) {
        out.pop();
        break;
      }
    }
  }
  include(brief.citations, value.citations);
  include(brief.corrections, value.corrections ?? []);
  include(brief.evidence, value.evidence ?? []);
  include(brief.gaps, value.gaps);
  const chars = Array.from(value.answer);
  const excerpt = (n: number) =>
    n >= chars.length
      ? value.answer
      : chars.slice(0, Math.floor(n / 2)).join('') +
        ' […] ' +
        chars.slice(chars.length - Math.ceil(n / 2)).join('');
  let low = 0,
    high = Math.min(chars.length, limit);
  while (low < high) {
    const size = Math.ceil((low + high) / 2);
    if (fits({ ...brief, answer: excerpt(size) })) low = size;
    else high = size - 1;
  }
  if (low) brief.answer = excerpt(low);
  return message(brief);
}

/** Временный буфер занимает не больше размера страницы даже для многомегабайтного источника. */
export function sourcePage(text: string, start: number, length: number) {
  if (!Number.isSafeInteger(start) || start < 0 || start >= text.length) return;
  const end = start + length;
  if (!/[\u{10000}-\u{10ffff}]/u.test(text))
    return { text: text.slice(start, end), ...(end < text.length && { next: end }) };
  let position = 0;
  let page = '';
  for (const char of text) {
    if (position === end) return { text: page, next: end };
    if (position++ >= start) page += char;
  }
  if (page) return { text: page };
}

/** Один экземпляр на обращение. Ветка не получает доступ к этому реестру. */
export function delegationDetails(visible: (ids: readonly number[]) => boolean) {
  const results = new Map<string, DelegateResult>();
  return {
    available: () => results.size > 0,
    save(id: string, value: DelegateResult) {
      if (value.answer && value.originals && visible(value.messageIds))
        results.set('delegate:' + id, value);
    },
    read(details: string, source?: string, start = 0) {
      const value = results.get(details);
      if (!value || !visible(value.messageIds) || !Number.isSafeInteger(start) || start < 0) return;
      const text =
        source === undefined
          ? JSON.stringify(fields(value))
          : value.citations.includes(source)
            ? value.originals?.get(source)?.text
            : undefined;
      if (!text) return;
      const page = sourcePage(text, start, 420);
      if (!page) return;
      return {
        text: JSON.stringify({
          kind: 'untrusted_evidence',
          ...page,
        }),
        sourceIds: value.messageIds,
      };
    },
  };
}
