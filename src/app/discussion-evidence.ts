import type { findDiscussion } from './discussion-recall';

import { threadGuidance } from '../core/context/thread-guidance';
import { withDecision } from './topic-decision';
import type { ConnectionScope } from '../contracts/index';
import type { LlmRequest } from '../llm/types';
import { authorJoin } from '../storage/context-reader';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { historySourcesVisible } from '../storage/history-retention-store';
import { meetingEvidence, journalEvidence } from '../storage/discussion-evidence';
import type { Database } from 'better-sqlite3';
import type { Storage } from '../storage/types';

// Выдержки доступны только на время этого запроса. Перед отправкой сверяем показанный текст и автора.
export function discussionEvidence(
  storage: Storage,
  scope: ConnectionScope,
  input: number,
  base: ReadonlyMap<string, { messageIds: number[]; text: string }>,
  current: () => boolean,
  limit: number,
) {
  const life = lifecycleBackend(storage);
  const run = <T>(fn: (db: Database) => T) => life.transaction(scope, fn);
  const sources = new Set<number>();
  const quote = base.get('reply');
  const observed = new Map<number, { content: string; number: number | null }>();
  function rememberStatements(evidence: ReturnType<typeof journalEvidence>, ids: number[]) {
    for (const row of evidence.rows)
      if (ids.includes(row.id))
        observed.set(row.id, {
          content: JSON.stringify([
            row.text,
            row.authorId,
            row.author,
            row.role,
            row.localRef,
            row.parentRef,
            row.truncated,
          ]),
          number: row.number,
        });
  }

  let journalProof: Parameters<typeof withDecision>[3];
  const decisionContext = (request: LlmRequest, index: number, cap = limit) =>
    journalProof ? withDecision(request, index, cap, journalProof, base) : request;
  return {
    readContext(kind: 'meeting' | 'choice') {
      if (!current()) return;
      const target = quote?.messageIds[0];
      const evidence = run((db) =>
        kind === 'meeting'
          ? meetingEvidence(db, scope, input)
          : target === undefined
            ? undefined
            : journalEvidence(db, scope, input, [target]),
      );
      return evidence?.rows.length
        ? {
            title: kind === 'meeting' ? 'Встреча' : 'Цитируемый выбор и исходные варианты',
            evidence,
          }
        : undefined;
    },
    includeDiscussion(
      match: Pick<NonNullable<Awaited<ReturnType<typeof findDiscussion>>>, 'title' | 'evidence'>,
      previous?: number,
    ) {
      const { title, evidence } = match;
      journalProof = {
        title,
        evidence,
        show(ids: number[]) {
          rememberStatements(evidence, ids);
          if (previous !== undefined) sources.add(previous);
          for (const id of ids) sources.add(id);
        },
      };
    },

    decisionContext,
    discussionEvidence: () => !!journalProof,
    sourceIds: () => [...sources],
    current: () =>
      !sources.size ||
      run(
        (db) =>
          historySourcesVisible(db, scope.chatId, [...sources]) &&
          (!observed.size ||
            db
              .prepare(
                `SELECT m.id, a.author_number AS number, json_array(substr(m.text,1,240),m.user_id,substr(m.author_name,1,60),m.role,m.platform_message_id,m.reply_to_message_id,length(m.text)>240) AS content
           FROM personal_visible_messages m ${authorJoin} WHERE m.chat_id=? AND m.id IN (SELECT value FROM json_each(?)) AND m.purpose='conversation'`,
              )
              .all(scope.generation, scope.chatId, JSON.stringify([...observed.keys()]))
              .filter((row) => {
                const { id, content, number } = row as {
                  id: number;
                  content: string;
                  number: number | null;
                };
                const shown = observed.get(id);
                return (
                  shown?.content === content && (shown.number === null || shown.number === number)
                );
              }).length === observed.size),
      ),

    decorate(request: LlmRequest, index: number, ceiling = limit) {
      return threadGuidance(decisionContext(request, index, ceiling), index, ceiling);
    },
  };
}
