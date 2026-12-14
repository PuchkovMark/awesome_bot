import type { ConnectionScope } from '../../contracts/lifecycle';
import { createHistoryFormatter } from '../../core/context/format';
import type { ContextMessage, ContextMessageReader } from '../../storage/context-types';

/** По подтверждённому reply дочитываем ближайшие звенья, от новых к старым.
 * Идентификаторы журнала остаются у харнеса. Видимость проверяется и после чтения. */
export async function readReplyBranch(
  reader: Pick<ContextMessageReader, 'reply'>,
  scope: ConnectionScope,
  reply: ContextMessage,
  cutoff: number,
  timezone: string,
  current: () => boolean,
) {
  const formatter = createHistoryFormatter(true, timezone);
  const ids: number[] = [];
  const parents: ReturnType<typeof formatter.entry>[] = [];
  let child = reply;
  while (child.replyToMessageId && parents.length < 3 && child.id > 1 && current()) {
    const row = await reader.reply(
      scope,
      child.replyToMessageId,
      Math.min(child.id - 1, cutoff),
      1024,
    );
    if (
      !current() ||
      !row ||
      row.purpose !== 'conversation' ||
      row.chatId !== scope.chatId ||
      row.id >= child.id
    )
      break;
    ids.push(row.id);
    parents.push(formatter.entry({ message: row, truncated: row.truncated }));
    child = row;
  }
  return { ids, parents };
}
