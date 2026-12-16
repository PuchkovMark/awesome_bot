import type { AuthorizationContext } from '../contracts/authorization';
import type { VerifyRecapMessages, RecapCandidate } from '../contracts/recap-recovery';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import { disclosesAuthorLabel } from '../core/message-router/author-label-disclosure';
import type { ContextMessage } from '../storage/context-types';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { laterReplies } from '../storage/reply-freshness';
import type { Storage } from '../storage/types';
import { memeScenes, renderMeme } from '../tools/meme-render';
import type { RuntimeTool, ToolReply } from '../tools/registry';

const denied = { text: '{"status":"denied"}', outcome: 'denied' } as const;
export function memeCurrent(
  storage: Storage,
  work: Pick<QueueHandlerInput, 'scope' | 'messageId' | 'route'>,
) {
  // После перезапуска самостоятельная шутка устаревает и без прямого ответа.
  // Явную просьбу в оживлённой беседе не отменяет посторонняя реплика.
  const frontier = work.route?.kind === 'initiative' ? work.messageId : null;
  return lifecycleBackend(storage).transaction(
    work.scope,
    (db) => laterReplies(db, work.scope, work.messageId, frontier, Date.now())?.length === 0,
  );
}

export function memeTool(
  storage: Storage,
  work: QueueHandlerInput,
  question: ContextMessage,
  principal: AuthorizationContext,
  source: (ref: string) => number | undefined,
  labels: ReadonlySet<string>,
  verify: VerifyRecapMessages,
): RuntimeTool {
  const initiative = work.route?.kind === 'initiative';
  const decline = (message: string): ToolReply => {
    const text = initiative ? '' : message;
    return { text, actionAnswer: { text } };
  };
  return {
    name: 'make_meme',
    access: 'write',
    requiredCapabilities: ['uploadPhoto', 'reply'],
    description:
      'Одна картинка вместо реплики. Для просьбы о меме или общей шутки при разрешённой инициативе. Не для объяснения, вопроса об умении или помощи. Шути о ситуации без имён, личных деталей и выдуманных цитат. Дословные строки сохрани. При неясности уточни. source — current, reply или historyN от старых. postpone — перенос, waiting — ожидание, choice — выбор, surprise — удивление.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['scene', 'source', 'top', 'bottom'],
      properties: {
        scene: { type: 'string', enum: memeScenes },
        source: { type: 'string', maxLength: 32 },
        top: { type: 'string', minLength: 1, maxLength: 1000 },
        bottom: { type: 'string', minLength: 1, maxLength: 1000 },
        verbatim: { type: 'boolean', description: 'Обе строки заданы автором' },
      },
    },
    async execute(args, context) {
      if (
        !work.route?.isGroupChat ||
        !['normal', 'active'].includes(work.route.mode) ||
        (initiative && work.route.mode !== 'active') ||
        context.authorization !== principal ||
        principal.kind !== 'chat' ||
        principal.chatId !== work.scope.chatId ||
        principal.userId !== question.userId ||
        question.id !== work.messageId ||
        question.role !== 'user' ||
        question.senderBot !== false ||
        question.purpose !== 'conversation' ||
        work.voiceTranscript !== undefined ||
        work.voiceAnswer ||
        work.signal.aborted ||
        !work.isCurrent()
      )
        return denied;
      const { scene, top, bottom } = args as { scene: string; top: string; bottom: string };
      const text = top + '\n' + bottom;
      if (
        disclosesAuthorLabel(text, question.text, [...labels]) ||
        /(?:https?:|www\.|@|\[id\d|\b(?:ref_|vk:)|\d(?:[ \-()]*\d){6})/iu.test(text)
      )
        return decline('Для мема нужна подпись без контактов, ссылок и личных данных.');
      if (
        args.verbatim &&
        (!question.text.includes(top) ||
          !question.text.includes(bottom, question.text.indexOf(top) + top.length))
      )
        return decline('Уточни дословно верхнюю и нижнюю строки.');
      const id = source(String(args.source));
      const reply = source('reply');
      const unavailable = 'Не вижу исходную реплику. Про что сделать мем?';
      if (!id || id > work.messageId || (question.replyToMessageId && !reply))
        return decline(unavailable);
      const ids = [...new Set([work.messageId, id, ...(reply ? [reply] : [])])];
      const current = () => memeCurrent(storage, work);
      const active = () => !work.signal.aborted && work.isCurrent() && current();
      if (!active()) return denied;
      const rows: RecapCandidate[] = [];
      for (const key of ids) {
        const message = await storage.contextMessages.get(work.scope, key);
        if (
          !message?.messageId ||
          !message.text.trim() ||
          message.purpose !== 'conversation' ||
          !active()
        )
          return decline(unavailable);
        rows.push({
          id: key,
          authorId: message.userId,
          platformId: message.messageId,
          text: message.text,
          timestamp: message.timestamp,
          role: message.role,
        });
      }
      try {
        const photo = await renderMeme(scene, top, bottom);
        if (photo === 'shorten')
          return decline('Подпись не помещается. Сократи её до пары коротких строк.');
        if (photo === 'unsupported')
          return decline('Не могу напечатать такую подпись. Попробуй заменить необычные символы.');
        if (!active()) return denied;
        const checked = await verify(work.scope.chatId, rows, active);
        if (
          !active() ||
          !rows.every((row) =>
            checked.some(
              (x) =>
                x.id === row.id &&
                x.outcome === 'confirmed' &&
                (x.editedText === null || x.editedText === row.text),
            ),
          )
        )
          return decline(unavailable);
        const caption = 'Мем «' + top + ' / ' + bottom + '»';
        return {
          text: caption,
          sourceIds: ids,
          current,
          actionAnswer: { text: caption, meme: photo },
        };
      } catch {
        return decline('Не получилось подготовить мем. Могу пошутить текстом.');
      }
    },
  };
}
