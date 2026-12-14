import type { ConnectionScope } from '../contracts/index';
import { localDay } from '../core/chat-summaries/calendar';
import type { ContextMessage } from '../storage/context-types';
import type { Storage } from '../storage/types';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { decisionReader } from '../storage/context-reader';
import type { HybridSnapshot } from '../storage/context-reader';
import type { HybridSearch } from '../tools/history';
import { mergeBranches } from '../storage/conversation-topics';

const request =
  /(?:чем (?:вс[её] )?(?:за|кон)|что (?:в итоге |там )?(?:с |по |про |реш|выбра|стало)|на ч[её]м останов|договорил|к чему пришл|как там|как дела с|итог|вспомни|помнишь|напомни,? (?:что|чем|как|где|на ч|кто)|верн[её]мся|что слышно)/iu;
const operation =
  /(?:забуд|удал|запомн|создай|запиши|сохрани|перешли|напомни (?:мне )?(?:через|в |на |завтра)|перескажи|сводк|дайджест)/iu;

export function recallSubject(text: string) {
  if (!request.test(text) || operation.test(text)) return;
  const quoted = text.match(/[«„“"‘]([^"”»“’\n]{2,96})["”»“’]/u)?.[1];
  const raw =
    quoted ??
    text.match(
      /(?:проект[а-яё]*|(?:что|решили|говорили|договорились|итог[иу]?) (?:с|про|по|насч[её]т)|верн[её]мся к|как дела с|как там|что слышно о|помнишь)\s+([^?.,!;\n]{2,96})/iu,
    )?.[1];
  const subject = raw?.trim().replace(/^(?:с |по |про |о )?(?:наше[мй]? |наш[ау]? )?/iu, '');
  if (
    !subject ||
    subject.includes('\0') ||
    /^(?:вчера|сегодня|этим|это|тогда|итоге|нами|встреч)/iu.test(subject)
  )
    return;
  return subject;
}

type Query = {
  subject: string;
  text: string;
  period?: { from: number; to: number };
  previous?: number;
};

export function discussionQuery(
  current: ContextMessage,
  timezone: string,
  previous?: ContextMessage,
): Query | undefined {
  const follow = /я про вчера|я имел[аи]? в виду вчера/iu.test(current.text);
  const prior =
    follow &&
    previous?.userId === current.userId &&
    previous.chatId === current.chatId &&
    previous.id < current.id
      ? previous
      : undefined;
  const text = prior?.text ?? current.text;
  const subject = recallSubject(text);
  if (!subject || (follow && !prior)) return;
  const day = /позавчера/iu.test(current.text)
    ? -2
    : /вчера/iu.test(current.text)
      ? -1
      : /сегодня/iu.test(current.text)
        ? 0
        : undefined;
  return {
    subject,
    text,
    ...(prior && { previous: prior.id }),
    ...(day !== undefined && { period: localDay(current.timestamp, timezone, day) }),
  };
}

function stem(word: string) {
  return word
    .toLocaleLowerCase('ru')
    .replaceAll('ё', 'е')
    .replace(/^(по|за|вы)(?=стро)/u, '')
    .slice(0, 5);
}

// При совпадении названий сравниваем дополнительные детали, не длину переписки.
function relevant(text: string, query: Query) {
  const terms = new Set((text.match(/[\p{L}\p{N}]{4,}/gu) ?? []).map(stem));
  const details = query.text
    .replace(query.subject, '')
    .replace(
      /(?:закончи|решил|договорил|остановил|утверди|вспомни|напомни|итог|проект)\p{L}*/giu,
      '',
    );
  const extra = (details.match(/[\p{L}\p{N}]{4,}/gu) ?? []).map(stem);
  if (/проект/iu.test(query.text) && /предлага|постро|разрабат|созда/iu.test(text)) return 2;
  if (extra.some((term) => terms.has(term))) return 2;
  return /проект/iu.test(query.text) && /проект/iu.test(text) ? 1 : 0;
}

export async function findDiscussion(
  storage: Storage,
  scope: ConnectionScope,
  cutoff: number,
  query: Query,
  isCurrent: () => boolean,
  hybrid?: HybridSearch,
  deadline = Infinity,
) {
  const life = lifecycleBackend(storage);
  const read = <T>(fn: (reader: ReturnType<typeof decisionReader>) => T) =>
    life.transaction(scope, (db) => fn(decisionReader(db, scope, cutoff, query.period)));
  const repeatedQuestion = (text: string) => request.test(text) && text.trimEnd().endsWith('?');
  const direct = read((reader) => {
    const substantive = (id: number) => {
      const row = reader.get(id);
      return row && !repeatedQuestion(row.text);
    };
    const exact = reader.search(query.subject).filter(substantive);
    const related =
      !exact.length || (!/[«„“"]/u.test(query.text) && exact.length < 4)
        ? reader.search(query.subject, true).filter(substantive)
        : [];
    return [...new Set([...exact, ...related])];
  });
  let semantic: HybridSnapshot | undefined;
  if (!direct.length && hybrid && isCurrent()) {
    const timeout = Math.min(1200, Math.floor((deadline - performance.now()) / 2));
    if (timeout > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        semantic = await Promise.race([
          hybrid(scope, {
            kind: 'search',
            cutoffId: cutoff,
            query: query.subject,
            limit: 12,
            ...query.period,
          }),
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), timeout);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      // Поиск даёт кандидатов. После проверки снимка зависимости ответа определяют
      // заново прочитанные строки журнала, показанные модели (rememberStatements).
      if (!isCurrent() || (semantic && !semantic.current())) return;
    }
  }
  if (!isCurrent()) return;
  const seeds = direct.length
    ? direct
    : (semantic?.hits
        .filter((hit) => !repeatedQuestion(hit.message.text))
        .map((hit) => hit.message.id) ?? []);
  return read((reader) => {
    const branches = new Map<number, ReturnType<typeof reader.branch>>();
    function branch(id: number) {
      if (!branches.has(id)) branches.set(id, reader.branch(id));
      return branches.get(id);
    }
    const candidates = seeds.slice(0, 4).flatMap((id) => {
      const path = branch(id);
      if (!path) return [];
      const around = reader.neighbors(id);
      // Сосед, который сам называет предмет, может уточнить его. Само соседство не создаёт reply.
      const named = around.filter(
        (r) =>
          r.text.toLocaleLowerCase('ru').includes(query.subject.toLocaleLowerCase('ru')) &&
          !seeds.includes(r.id),
      );
      const matches = Math.max(
        ...path.rows.map((r) => relevant(r.text, query)),
        ...named.map((r) => relevant(r.text, query)),
      );
      return [{ id, matches }];
    });
    const bestScore = Math.max(...candidates.map((c) => c.matches));
    const best = candidates.filter(
      (c) =>
        c.matches === bestScore ||
        (c.matches > 0 &&
          /решил|согласова|утвердил|отложил|отмени|по проекту/iu.test(
            reader.get(c.id)?.text ?? '',
          )),
    );
    const selected = (best.length ? best : candidates).map((c) => c.id);
    const evidence = mergeBranches({ ...reader, branch }, selected);
    evidence.incomplete ||=
      seeds.length > 4 ||
      candidates.length < Math.min(4, seeds.length) ||
      (!direct.length && semantic?.coverage !== 'complete');
    return {
      title: query.subject,
      evidence,
      coverage: direct.length ? 'literal' : (semantic?.coverage ?? 'unavailable'),
    };
  });
}
