import type { ConnectionScope } from '../../contracts';
import type { PersonaReplies, ReplyPurpose } from '../../contracts/persona-reply';
import type { QueueCompletion, QueueSettlement } from '../chat-queue/types';
import type { NoticeKind } from '../../storage/notice-types';
import { personaWordings } from '../../storage/persona-wordings';
import { samePersona } from '../personas/reply';

// У этих исходов нет доступного завершающего хода. Другие отказы, включая
// отклонённый вызов инструмента, должны получить собственную формулировку.
const unavailable = new Set<NoticeKind>([
  'token_budget_exhausted',
  'quota_exhausted',
  'llm_wait_timeout',
  'llm_provider_paused',
  'rate_limit',
  'error',
  'empty',
  'refused',
  'incomplete',
  'attempt_limit',
  'missing_system_prompt',
]);
export function technicalNotice(kind: NoticeKind | undefined) {
  return kind !== undefined && unavailable.has(kind);
}

/** Проверяем окончательный текст после привязки адресата и подготовки файла.
 * При отказе вложения новый текст получает собственную проверку до отправки. */
export function publicationWording(
  storage: object,
  compose: PersonaReplies,
  work: QueueSettlement,
  scope: ConnectionScope,
  prepared: QueueCompletion['authored'],
) {
  const cache = personaWordings(storage);
  let current = () => true;
  let written: string | undefined;
  let technical = false;
  let elapsed = 0;
  const initiative = work.route?.kind === 'initiative';
  return {
    current: () => current(),
    technical: () => technical,
    duration: () => elapsed,
    async write(text: string, kind: ReplyPurpose, operation?: string, cause?: NoticeKind) {
      if (!text || written === text) return text;
      if (prepared && prepared.text === text) {
        current = () => samePersona(prepared.version, cache.persona(scope)?.ref ?? null);
        if (!current()) return;
        technical = prepared.technical === true;
        written = text;
      } else {
        const key =
          operation ??
          (work.jobId !== undefined ? 'publication:' + work.jobId + ':' + kind : undefined);
        const start = performance.now();
        const answer = await compose({
          kind,
          chatId: scope.chatId,
          scope,
          text,
          signal: work.signal,
          current: work.isCurrent,
          ...((kind === 'imageCaption' || kind === 'editCaption') && { singleAttempt: true }),
          ...(initiative && { initiative: true }),
          ...(cause && { context: cause }),
          ...(key && { key }),
        });
        elapsed += performance.now() - start;
        if (!answer || answer.chatId !== scope.chatId || !answer.current()) return;
        current = answer.current;
        technical = answer.origin === 'technical';
        written = answer.text;
      }
      if (technical && initiative) return;
      return written;
    },
  };
}
