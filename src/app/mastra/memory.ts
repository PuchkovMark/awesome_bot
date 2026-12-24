import { z } from 'zod';
import type { SummaryRun } from '../../core/chat-summaries/worker';
import { maxMemoryChanges, memoryStore, type MemoryChange } from '../../storage/memory-evidence';

const ordinal = z.number().int().positive();
const proposal = z.strictObject({
  row: ordinal,
  quote: z.string().trim().min(1).max(512),
  text: z.string().trim().min(1).max(512).optional(),
  status: z.enum(['confirmed', 'reported', 'uncertain', 'cancelled']),
  actor: ordinal.optional(),
  participant: ordinal.optional(),
  earlier: ordinal.optional(),
  eventTime: z.string().trim().min(1).max(96).optional(),
});
const instruction =
  ' Раздели пересказ и память. В facts допустимы только массивы, в каждом один самостоятельный факт и номера реплик. Раздели разные обещания даже в одной фразе. ' +
  'Всегда возвращай список memory. Выбери полезные для будущих вопросов решения, причины, обещания и их изменения. Если сохранять нечего, верни пустой список. Пропускай шутки, цитаты, команды, реакции и повторы. Объекты с полем status допустимы только в memory. ' +
  'row — номер новой реплики, quote — дословная реплика целиком, повторять её в text не нужно. Для длинной реплики дай цитату от 12 знаков и добавь text с полной формулировкой. confirmed — лично подтвердил со всеми условиями, reported — со слов, uncertain — предположение, cancelled — отмена. ' +
  'Необязательные поля memory — earlier (номер изменённой записи из remembered), actor и participant (номера реплик исполнителя и участника), eventTime (время события из реплики). ' +
  'В remembered после времени могут идти пары [роль, метка uN]. Для отказа от своего обещания сверь метку автора с rows. ' +
  'Если новая реплика меняет запись из remembered, отрази поправку в memory с earlier, даже если уже исправил пересказ.';

const example = [{ row: 3, quote: 'Заберу посылку.', status: 'confirmed' }] satisfies z.infer<
  typeof proposal
>[];

// Наблюдение входит в уже оплачиваемую порцию Mastra. На слиянии сводок новых свидетельств нет.
export function memoryObserver(storage: object): NonNullable<SummaryRun['observe']> {
  const memory = memoryStore(storage);
  return (scope, selected, fresh, texts) => {
    const first = selected.find((id) => fresh.has(id));
    if (first === undefined) return;
    const recent = memory.read(scope, first);
    let prior = recent.slice(0, 8);
    if (recent.length > 8) {
      const replies: number[] = [];
      const latest: string[] = [];
      const corrections: string[] = [];
      for (const [id, parent] of fresh) {
        if (parent && parent < first) replies.push(parent);
        const text = texts.get(id);
        if (!text) continue;
        const priority =
          /(?:перенос|перенес|передум|вместо|отмен|исправ|теперь|изменил|уточн|отказ)/iu.test(text);
        const group = priority ? corrections : latest;
        group.push(text.slice(0, 512));
        if (group.length > 8) group.shift();
      }
      const linked = replies.length ? memory.read(scope, first, { sources: replies }) : [];
      const relevant = memory.related(
        scope,
        first,
        [...corrections.reverse(), ...latest.reverse()].join(' '),
      );
      const candidates = new Map(
        [...linked, ...relevant, ...prior].map((entry) => [entry.id, entry]),
      );
      prior = Array.from(candidates.values()).slice(0, 8);
    }
    return {
      instruction,
      example,
      remembered: prior.map((p, i) => {
        const labels = p.people.flatMap(({ role, number }) =>
          number === null ? [] : [[role, 'u' + number]],
        );
        const entry = [i + 1, p.status, p.text, p.eventTime];
        return labels.length ? [...entry, labels] : entry;
      }),
      current: () => memory.current(scope, first, prior),
      resolve(reply) {
        const parsed: unknown = JSON.parse(reply);
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          !('memory' in parsed) ||
          !Array.isArray(parsed.memory)
        )
          return [];
        const changes: MemoryChange[] = [];
        for (const item of parsed.memory.slice(0, maxMemoryChanges)) {
          const parsed = proposal.safeParse(item);
          if (!parsed.success) continue;
          const { row, quote, status, earlier, actor, participant, eventTime } = parsed.data;
          const source = selected[row - 1];
          if (!source || !fresh.has(source)) continue;
          const statement = texts.get(source)?.trim();
          if (
            !statement ||
            !statement.includes(quote) ||
            (statement !== quote && (!parsed.data.text || quote.length < 12)) ||
            /^(?:[+👍]|ок|да|нет|[«“„">].*)[.!]?$/iu.test(statement)
          )
            continue;
          const previous = earlier ? prior[earlier - 1]?.id : undefined;
          if (earlier && !previous) continue;
          const performer = actor ? selected[actor - 1] : undefined;
          const subject = participant ? selected[participant - 1] : undefined;
          if (
            (actor && (!performer || !texts.has(performer))) ||
            (participant && (!subject || !texts.has(subject)))
          )
            continue;
          const sources: MemoryChange['sources'] = [{ id: source, role: 'author' }];
          if (performer) sources.push({ id: performer, role: 'actor' });
          if (subject) sources.push({ id: subject, role: 'participant' });
          const parent = fresh.get(source);
          if (parent && selected.includes(parent)) sources.push({ id: parent, role: 'basis' });
          // Дословная цитата в одной части ответа не подтверждает свободный
          // пересказ из другой. У отрицания нельзя отрезать начало фразы.
          const text = parsed.data.text ?? statement;
          let fact = text;
          let confidence = status;
          if (status === 'confirmed') {
            const indirect =
              (performer && performer !== source) ||
              /(?:^|\s)(?:обещает|принес[её]т|возьм[её]т|сделает|согласится)(?:\s|[.!?,]|$)/iu.test(
                statement,
              ) ||
              (!/(?:^|\s)(?:я|мы)(?!\p{L})/iu.test(statement) &&
                /(?:^|\s)(?:обещал[аи]?|подтвердил[аи]?|сказал[аи]?)(?!\p{L})/iu.test(statement));
            const uncertain =
              /(?:^|[^\p{L}])(?:не|нет|ни|никогда|вряд|отказываюсь|передумал[аи]?|возможно|наверное|если|шучу|шутка|может|попробую)(?!\p{L})|\?/iu.test(
                statement,
              );
            if (indirect || uncertain || !quote.includes(text) || !statement.startsWith(text)) {
              if (statement.length > 512) continue;
              fact = statement;
              confidence = indirect ? 'reported' : 'uncertain';
            }
          }
          changes.push({
            text: fact,
            status: confidence,
            sources,
            ...(previous && { previous }),
            ...(eventTime && statement.includes(eventTime) && { eventTime }),
          });
        }
        return changes;
      },
    };
  };
}
