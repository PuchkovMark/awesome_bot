import type { SummaryFact, SummaryMessage } from '../../storage/chat-summary-store';
import { meaningful, SummaryFailure } from './compress';

export type RecapDraft = {
  text: string;
  facts: SummaryFact[];
  memory?: import('../../storage/memory-evidence').MemoryChange[];
};

// Частичный ответ не становится завершённой сводкой. Оставляем только
// самостоятельные записи, для которых проверена связь с новым сообщением.
export class IncompleteRecap extends SummaryFailure {
  readonly verified: readonly SummaryFact[];
  constructor(verified: readonly SummaryFact[]) {
    super('unavailable');
    this.verified = verified;
  }
}

interface Sources {
  readonly prior: readonly { fact: SummaryFact; through: number }[];
  readonly fresh: ReadonlyMap<number, SummaryMessage['reply']>;
  readonly texts: ReadonlyMap<number, string>;
  readonly read: (ids: readonly number[]) => readonly SummaryMessage[];
}

function requireValid(valid: unknown): asserts valid {
  if (!valid) throw new SummaryFailure('unavailable');
}

function ordinal(value: unknown, size: number): number {
  requireValid(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= size,
  );
  return value - 1;
}

function parseFact(fact: unknown, ids: readonly number[]): SummaryFact {
  requireValid(Array.isArray(fact) && typeof fact[0] === 'string' && fact[0].trim());
  // Модель иногда возвращает [текст,[1,2]]. Допустима только одна обёртка.
  const numbers: unknown[] = fact.length === 2 && Array.isArray(fact[1]) ? fact[1] : fact.slice(1);
  requireValid(numbers.length);
  const refs = numbers.map((n) => ids[ordinal(n, ids.length)]!);
  return [fact[0].trim(), ...new Set(refs)];
}

function uniqueFacts(facts: readonly SummaryFact[]): SummaryFact[] {
  // Одинаковые фразы о разных встречах могут иметь разные основания.
  const seen = new Set<string>();
  return facts.filter(([text, ...refs]) => {
    const key = JSON.stringify([text, ...refs.sort((a, b) => a - b)]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function requestsReaction(question: string, reaction: string) {
  // Просьба должна называть знак. «Не ставьте плюс» и «Поставьте стол.
  // На улице плюс 20» не задают способ подтверждения.
  const request =
    /(?<!\p{L})(не\s+)?(?:поставь|ставь|ответь|напиши|отметь|подтверди|оставь|пришли|дай|кинь)(?:те)?(?:сь|ся)?(?:,?\s+пожалуйста,?)?\s+(?:в\s+ответ\s+)?[«“„"']?(плюс(?:ик)?(?:ом)?|\+|👍|ок)(?!\p{L})/giu;
  for (const [, denied, marker] of question.matchAll(request)) {
    if (denied || !marker) continue;
    const sign = /^плюс/iu.test(marker) ? '+' : marker.toLowerCase();
    if (sign === reaction.toLowerCase()) return true;
  }
  return false;
}

// Проверяем только тексты, предъявленные в этой порции. Отсутствующий
// вопрос нельзя восстановить по соседству реплик или по словам модели.
function reactions(sources: Sources) {
  const links = new Map<number, number | null>();
  for (const [id, parent] of sources.fresh) {
    const text = sources.texts.get(id)?.trim();
    if (!text || text.length > 2 || meaningful(text)) continue;
    const question = parent ? sources.texts.get(parent) : undefined;
    links.set(id, parent && question && requestsReaction(question, text) ? parent : null);
  }
  return links;
}

function withQuestion(fact: SummaryFact, links: ReadonlyMap<number, number | null>): SummaryFact {
  const [text, ...refs] = fact;
  for (const id of refs) {
    if (!links.has(id)) continue;
    const parent = links.get(id);
    requireValid(parent && (refs.length === 1 || refs.includes(parent)));
    if (refs.length === 1) return [text, parent, id];
  }
  return fact;
}

/** Номера фактов живут только внутри текущего запроса. Удаления без замены нет.
 * Для отмены сохраняем новый факт об отмене со старыми и новыми основаниями. */
function revisedFacts(
  sources: Sources,
  ids: readonly number[],
  proposed: readonly SummaryFact[],
  changes: readonly unknown[],
  links: ReadonlyMap<number, number | null>,
) {
  const earlier = new Set(sources.prior.flatMap(({ fact }) => fact.slice(1)));
  const pending = new Map<number, { text: string; source: number; quote: string }>();
  const proofIds = new Set<number>();
  for (const change of changes) {
    requireValid(
      change &&
        typeof change === 'object' &&
        'id' in change &&
        'row' in change &&
        'text' in change &&
        'quote' in change,
    );
    const old = ordinal(change.id, sources.prior.length);
    const { text: replacement, quote } = change;
    requireValid(typeof replacement === 'string' && replacement.trim());
    const row = ordinal(change.row, ids.length);
    const source = ids[row]!;
    requireValid(typeof quote === 'string' && quote.trim());
    requireValid(!pending.has(old));
    // Нельзя переписать факт по более ранней реплике или по той же заметке.
    requireValid(row >= sources.prior[old]!.through);
    // При объединении частей подтверждение может находиться в более поздней заметке.
    requireValid(sources.fresh.has(source) || earlier.has(source));
    pending.set(old, { text: replacement.trim(), source, quote });
    proofIds.add(source);
  }
  const evidence = new Map(sources.read([...proofIds]).map((m) => [m.id, m]));
  const absorbed = new Set<string>();
  const active = sources.prior.flatMap(({ fact }, i): SummaryFact[] => {
    const change = pending.get(i);
    if (!change) return [fact];
    const message = evidence.get(change.source);
    requireValid(message);
    const [, ...before] = fact;
    // Короткие ответы сверяем полностью, для длинной цитаты допустима выдержка.
    requireValid(
      message.text.trim() === change.quote.trim() ||
        (change.quote.trim().length >= 12 && message.text.includes(change.quote)),
    );
    requireValid(!message.reply || before.includes(message.reply));
    const { text } = change;
    // Во второй готовой части сама поправка могла стать отдельным фактом.
    // Её единственное основание уже перенесено в уточнённую запись.
    absorbed.add(JSON.stringify([text, change.source]));
    // Если модель повторила прежнее решение отдельным предложением,
    // последующая отмена обещания не должна отменить и это решение.
    const prefix = factText([fact]) + ' ';
    if (links.has(change.source) && text.startsWith(prefix)) {
      const answer = text.slice(prefix.length).trim();
      requireValid(answer);
      return [fact, [answer, ...before, change.source]];
    }
    return [[text, ...before, change.source]];
  });
  // Повтор старой заметки и произвольное переименование её источников не являются новыми фактами.
  for (const fact of proposed) {
    const [, ...refs] = fact;
    const added = refs.filter((id) => sources.fresh.has(id));
    const questions = new Set(added.map((id) => sources.fresh.get(id)));
    const confirmations = new Set(added.map((id) => links.get(id)));
    if (
      added.length &&
      refs.every(
        (id) =>
          sources.fresh.has(id) ||
          (questions.has(id) &&
            (!earlier.has(id) || confirmations.has(id) || sources.texts.get(id)?.includes('?'))),
      )
    )
      active.push(fact);
  }
  return uniqueFacts(
    active.filter((fact) => fact.length !== 2 || !absorbed.has(JSON.stringify(fact))),
  );
}

export function factText(facts: readonly SummaryFact[]) {
  return facts.map(([line]) => (/[.!?…]$/u.test(line) ? line : line + '.')).join(' ');
}

/** Сначала проверяем весь ответ. Никаких изменений сохранённой версии до проверки. */
export function recapDraft(text: string, ids: readonly number[], sources?: Sources): RecapDraft {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SummaryFailure('unavailable');
  }
  requireValid(
    data &&
      typeof data === 'object' &&
      (!('text' in data) || (typeof data.text === 'string' && data.text.trim())) &&
      'facts' in data &&
      Array.isArray(data.facts),
  );
  const links = sources ? reactions(sources) : new Map<number, number | null>();
  const proposed: SummaryFact[] = [];
  let damaged = false;
  const disputed = new Set<number>();
  for (const item of data.facts) {
    try {
      proposed.push(withQuestion(parseFact(item, ids), links));
    } catch (error) {
      if (!(error instanceof SummaryFailure)) throw error;
      damaged = true;
      if (Array.isArray(item)) {
        for (const n of item.slice(1).flat()) {
          if (Number.isSafeInteger(n) && n >= 1 && n <= ids.length) disputed.add(ids[n - 1]!);
        }
      }
    }
  }
  const changes: unknown = 'changes' in data ? data.changes : [];
  requireValid(Array.isArray(changes));
  if (damaged) {
    if (sources && !changes.length) {
      // Подтверждение и просьба составляют одно основание. Сохраняем
      // только проверенную пару целиком, даже если чужая реакция ошибочна.
      const verified = uniqueFacts(
        proposed.filter(([, ...refs]) => {
          if (refs.some((id) => !sources.fresh.has(id) || disputed.has(id))) return false;
          const [first, second] = refs;
          if (first === undefined) return false;
          if (second === undefined) return !links.has(first);
          return refs.length === 2 && (links.get(first) === second || links.get(second) === first);
        }),
      );
      const covered = new Set(verified.flatMap(([, ...refs]) => refs));
      if (covered.size && covered.size < sources.fresh.size) throw new IncompleteRecap(verified);
    }
    throw new SummaryFailure('unavailable');
  }
  // При обновлении достаточно новых фактов и полных замен. Повторять весь
  // пересказ в ответе модели не нужно. Старые ответы с text также читаются.
  const summary = 'text' in data && typeof data.text === 'string' ? data.text.trim() : '';
  if (!sources?.prior.length) requireValid(!changes.length);
  const facts = sources?.prior.length
    ? revisedFacts(sources, ids, proposed, changes, links)
    : uniqueFacts(proposed);
  // Непроверенное подтверждение не должно продвигать границу пересказа.
  if (links.size) {
    const accounted = new Set<number>();
    for (const [, ...refs] of facts) {
      for (const id of refs) {
        const parent = links.get(id);
        if (parent === undefined) continue;
        requireValid(parent && refs.includes(parent));
        accounted.add(id);
      }
    }
    for (const [id, parent] of links) requireValid(parent === null || accounted.has(id));
  }
  requireValid(facts.length || summary);
  // Факт может остаться в БД и при этом исчезнуть из видимого текста.
  // В таком случае собираем ответ из действующих формулировок без повторного запроса.
  const normalized = summary.toLowerCase();
  const complete =
    !changes.length &&
    (!links.size || !facts.length) &&
    facts.every(([line]) => normalized.includes(line.toLowerCase()));
  return { text: complete ? summary : factText(facts), facts };
}
