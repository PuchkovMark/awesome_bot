import type { SummaryFact, SummaryMessage } from '../../storage/chat-summary-store';
import { SummaryFailure } from './compress';

export type RecapDraft = { text: string; facts: SummaryFact[] };

interface Sources {
  readonly prior: readonly { fact: SummaryFact; through: number }[];
  readonly fresh: ReadonlyMap<number, SummaryMessage['reply']>;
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
  // Hy4 иногда возвращает [текст,[1,2]]. Допустима только одна обёртка.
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

/** Номера фактов живут только внутри текущего запроса. Удаления без замены нет.
 * Для отмены сохраняем новый факт об отмене со старыми и новыми основаниями. */
function revisedFacts(
  sources: Sources,
  ids: readonly number[],
  proposed: readonly SummaryFact[],
  changes: readonly unknown[],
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
  const active = sources.prior.map(({ fact }, i): SummaryFact => {
    const change = pending.get(i);
    if (!change) return fact;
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
    return [text, ...before, change.source];
  });
  // Повтор старой заметки и произвольное переименование её источников не являются новыми фактами.
  for (const fact of proposed) {
    const [, ...refs] = fact;
    const added = refs.filter((id) => sources.fresh.has(id));
    // Новый ответ может ссылаться на вопрос из прежней части, даже если
    // для того вопроса отдельного факта не было.
    const questions = new Set(added.map((id) => sources.fresh.get(id)));
    if (
      added.length &&
      refs.every((id) => sources.fresh.has(id) || (!earlier.has(id) && questions.has(id)))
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
  const proposed = data.facts.map((fact: unknown) => parseFact(fact, ids));
  const changes: unknown = 'changes' in data ? data.changes : [];
  requireValid(Array.isArray(changes));
  // При обновлении достаточно новых фактов и полных замен. Повторять весь
  // пересказ в ответе модели не нужно. Старые ответы с text также читаются.
  const summary = 'text' in data && typeof data.text === 'string' ? data.text.trim() : '';
  if (!sources?.prior.length) requireValid(!changes.length);
  const facts = sources?.prior.length
    ? revisedFacts(sources, ids, proposed, changes)
    : uniqueFacts(proposed);
  requireValid(facts.length || summary);
  // Факт может остаться в БД и при этом исчезнуть из видимого текста.
  // В таком случае собираем ответ из действующих формулировок без повторного запроса.
  const normalized = summary.toLowerCase();
  const complete =
    !changes.length && facts.every(([line]) => normalized.includes(line.toLowerCase()));
  return { text: complete ? summary : factText(facts), facts };
}
