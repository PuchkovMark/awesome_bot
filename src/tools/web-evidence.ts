import type { RuntimeTool } from './registry';

type Fragment = {
  ref: string;
  excerpt: string;
  title: string;
  published?: string;
  truncated?: boolean;
};

const denied = { outcome: 'denied', text: '{"status":"invalid_selection"}' } as const;

/** Срок жизни совпадает с одним вызовом webTools. Модель выбирает смысл,
 *  хранилище подтверждает происхождение текста и не обращается к сети. */
export function webEvidence(current: () => boolean) {
  const cards = new Map<string, Fragment[]>();
  let selected: Set<string> | undefined;
  function remember(card: Fragment) {
    const known = cards.get(card.ref) ?? [];
    if (!known.some((entry) => entry.excerpt === card.excerpt)) known.push(card);
    cards.set(card.ref, known);
  }

  const tool: RuntimeTool = {
    name: 'select_web_evidence',
    access: 'read',
    description:
      'Завершить чтение. Оставь для ответа нужные ref и по желанию дословные отрывки excerpt. Сохрани разногласия и уточнения. Если уже можешь ответить, отвечай сразу.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['parts'],
      properties: {
        parts: {
          type: 'array',
          maxItems: 6,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['ref'],
            properties: {
              ref: { type: 'string', maxLength: 32 },
              excerpt: { type: 'string', minLength: 1, maxLength: 1000 },
            },
          },
        },
      },
    },
    async execute(args, _context, _call, fits) {
      const parts = args.parts as { ref: string; excerpt?: string }[];
      if (!current() || !parts.length || selected) return denied;
      const results: Fragment[] = [];
      const refs = new Set<string>();
      for (const { ref, excerpt } of parts) {
        const card = cards
          .get(ref)
          ?.findLast(
            (c) => excerpt === undefined || (excerpt.trim() && c.excerpt.includes(excerpt)),
          );
        if (!card) return denied;
        if (results.some((r) => r.ref === ref && r.excerpt === (excerpt ?? card.excerpt))) continue;
        refs.add(ref);
        results.push(
          excerpt && excerpt !== card.excerpt ? { ...card, excerpt, truncated: true } : card,
        );
      }
      const text = JSON.stringify({ results });
      if (Buffer.byteLength(text) > 8192 || (fits && !fits(text))) return denied;
      selected = refs;
      return { text, readyForAnswer: true };
    },
  };

  // Удалить только одинаковые веб-результаты. Совпадающие формулировки
  // у разных источников, значения других инструментов и их порядок важны.
  function compact(text: string, replace = false): string | undefined {
    if (!cards.size || !text.includes('ref_')) return text;
    const seen = new Set<string>();
    let changed = false;
    const value = JSON.parse(text, (_key, v: unknown) => {
      if (Array.isArray(v)) return v.filter((item) => item !== undefined);
      if (!v || typeof v !== 'object') return v;
      const row = v as Record<string, unknown>;
      if (typeof row.ref !== 'string' || !cards.has(row.ref)) return v;
      // Вычисление в run_code вправе вернуть часть строки, но не подменить цитату.
      const snippet = row.excerpt;
      if (
        typeof snippet === 'string' &&
        !cards.get(row.ref)?.some((card) => card.excerpt.includes(snippet))
      ) {
        changed = true;
        return { status: 'invalid_selection' };
      }
      const key = JSON.stringify(v);
      if (replace || seen.has(key)) {
        changed = true;
        return undefined;
      }
      seen.add(key);
      return v;
    });
    return changed ? JSON.stringify(value) : text;
  }
  return {
    tool,
    remember,
    compact,
    available: () => cards.size > 0 && !selected && current(),
    allows: (ref: string) => !selected || !cards.has(ref) || selected.has(ref),
  };
}
