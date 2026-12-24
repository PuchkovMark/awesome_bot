import type { AuthorizationContext } from '../contracts/authorization';
import type { VerifyRecapMessages, RecapCandidate } from '../contracts/recap-recovery';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import { disclosesAuthorLabel } from '../core/message-router/author-label-disclosure';
import type { ContextMessage } from '../storage/context-types';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { laterReplies } from '../storage/reply-freshness';
import type { Storage } from '../storage/types';
import { recentMemeScenes } from '../storage/web-answer-sources';
import { renderMeme } from '../tools/meme-render';
import { sceneOptions, scenes, storedScene, readScene } from '../tools/meme-scenes';
import type { RuntimeTool, ToolReply } from '../tools/registry';

const denied = { text: '{"status":"denied"}', outcome: 'denied' } as const;

export const initiativeMemeHint =
  'Одна шутка по ситуации вместо реплики, без имён и цитат. Две короткие строки, source=current. Если неуместно, пропусти.';

export function publishedMeme(
  storage: Storage,
  work: Pick<QueueHandlerInput, 'scope'>,
  message: ContextMessage | null | undefined,
) {
  if (
    message?.role !== 'assistant' ||
    message.purpose !== 'conversation' ||
    message.attachmentCount !== 1 ||
    !message.text.startsWith('Мем «') ||
    !message.text.endsWith('»') ||
    !message.text.includes(' / ')
  )
    return;
  const { scope } = work;
  // Проверяем квитанцию в этой беседе. Одна только подпись не доказывает отправку.
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const row = db
      .prepare(
        `SELECT json_extract(p.attachments,'$[0]') AS photo, p.meme_scene AS scene
      FROM web_photo_publications p JOIN queue_jobs j ON j.id=p.job_id
      JOIN context_visible_messages a ON a.chat_id=j.chat_id AND a.platform_message_id=p.receipt
      JOIN context_visible_messages q ON q.id=j.message_id AND q.chat_id=j.chat_id
      WHERE j.chat_id=? AND j.generation=? AND a.id=? AND p.receipt=? AND json_array_length(p.attachments)=1`,
      )
      .get(scope.chatId, scope.generation, message.id, message.messageId) as
      { photo: string; scene: string | null } | undefined;
    return row?.photo ? { ...row, scene: row.scene ? readScene(row.scene) : null } : undefined;
  });
}

export function memeCurrent(
  storage: Storage,
  work: Pick<QueueHandlerInput, 'scope' | 'messageId' | 'route'>,
) {
  // После перезапуска самостоятельная шутка устаревает и без прямого ответа.
  // Явную просьбу в оживлённой беседе не отменяет посторонняя реплика.
  const frontier = work.route?.kind === 'initiative' ? work.messageId : null;
  return lifecycleBackend(storage).transaction(work.scope, (db) => {
    // Задание помнит назначенный разговор и после переключения. Для мема
    // дополнительно сверяем, что именно этот разговор сейчас открыт.
    if (
      !work.route?.isGroupChat &&
      (work.route?.kind !== 'direct_message' ||
        !db
          .prepare(
            `SELECT 1 FROM private_context_messages p JOIN private_context_heads h
      USING(chat_id,generation) WHERE p.chat_id=? AND p.generation=? AND p.message_id=? AND p.number=h.active`,
          )
          .get(work.scope.chatId, work.scope.generation, work.messageId))
    )
      return false;
    return laterReplies(db, work.scope, work.messageId, frontier, Date.now())?.length === 0;
  });
}

export function memeTool(
  storage: Storage,
  work: QueueHandlerInput,
  question: ContextMessage,
  principal: AuthorizationContext,
  source: (ref: string) => number | undefined,
  labels: ReadonlySet<string>,
  verify: VerifyRecapMessages,
  original?: ReturnType<typeof publishedMeme>,
): RuntimeTool {
  const initiative = work.route?.kind === 'initiative';
  const available = () =>
    sceneOptions(recentMemeScenes(storage, work.scope).map(readScene), original?.scene);
  const choices = available();
  const guide = choices
    .map((scene) =>
      scene === 'keep'
        ? 'keep — только если автор явно просит оставить картинку и заменить подпись, source=reply'
        : scene + ' — ' + scenes[scene].hint,
    )
    .join('. ');
  let shortening = false;
  const decline = (message: string): ToolReply => {
    const text = initiative ? '' : message;
    return { text, actionAnswer: { text } };
  };
  return {
    name: 'make_meme',
    access: 'write',
    requiredCapabilities: ['uploadPhoto', 'reply'],
    description: initiative
      ? initiativeMemeHint +
        ' ' +
        choices
          .filter((scene) => scene !== 'keep')
          .map((scene) => scene + ' ' + scenes[scene].hint.split(' — ')[0])
          .join(', ')
      : (original
          ? 'Автор отвечает на твой мем. Если просит переделать шутку, сделай другой мем на местном шаблоне с новой подписью и source=reply. '
          : '') +
        'Одна картинка вместо реплики. Для просьбы о меме или общей шутки при разрешённой инициативе. Не для объяснения, вопроса об умении или помощи. Шути о ситуации без имён и личных деталей, цитируй точно. Дословные строки сохрани. Свои подписи делай короткими, до 40 знаков каждая. При неясности уточни. source — current, reply или historyN от старых. Выбери приём под развязку шутки. Имя бота в обращении не задаёт героя. ' +
        guide,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['scene', 'source', 'top', 'bottom'],
      properties: {
        scene: { type: 'string', enum: choices },
        source: { type: 'string', maxLength: 32 },
        top: { type: 'string', minLength: 1, maxLength: 1000 },
        bottom: { type: 'string', minLength: 1, maxLength: 1000 },
        verbatim: { type: 'boolean', description: 'Обе строки заданы автором' },
      },
    },
    async execute(args, context) {
      if (
        !work.route ||
        (!work.route.isGroupChat &&
          (work.route.kind !== 'direct_message' || question.chatId !== question.userId)) ||
        !['normal', 'active'].includes(work.route.mode) ||
        (initiative && work.route.mode !== 'active') ||
        context.authorization !== principal ||
        principal.kind !== 'chat' ||
        principal.chatId !== work.scope.chatId ||
        principal.userId !== question.userId ||
        question.id !== work.messageId ||
        question.role !== 'user' ||
        question.senderBot !== false ||
        !!question.forwardedIds?.length ||
        !!question.forwardedSources?.length ||
        question.purpose !== 'conversation' ||
        work.voiceTranscript !== undefined ||
        work.voiceAnswer ||
        work.signal.aborted ||
        !work.isCurrent()
      )
        return denied;
      const { top, bottom } = args as { top: string; bottom: string };
      const choice = choices.find((item) => item === args.scene);
      if (!choice || !available().includes(choice)) return denied;
      const scene = choice === 'keep' ? args.source === 'reply' && original?.scene : choice;
      if (!scene) return denied;
      const text = top + '\n' + bottom;
      if (
        disclosesAuthorLabel(text, question.text, [...labels]) ||
        /(?:https?:|www\.|@|\[id\d|\b(?:ref_|vk:)|\d(?:[ \-()]*\d){6})/iu.test(text)
      )
        return decline('Для мема нужна подпись без контактов, ссылок и личных данных.');
      const supplied =
        question.text.includes(top) &&
        question.text.includes(bottom, question.text.indexOf(top) + top.length);
      if (args.verbatim && !supplied) return decline('Уточни дословно верхнюю и нижнюю строки.');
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
        const publication = publishedMeme(storage, work, message);
        if (
          key === reply &&
          original &&
          (publication?.photo !== original.photo || publication.scene !== original.scene)
        )
          return decline(unavailable);
        rows.push({
          id: key,
          authorId: message.userId,
          platformId: message.messageId,
          text: message.text,
          timestamp: message.timestamp,
          role: message.role,
          ...(publication && { publishedPhoto: publication.photo }),
        });
      }
      try {
        const photo = await renderMeme(scene, top, bottom);
        if (photo === 'shorten') {
          if (supplied) return decline('Подпись не помещается. Сократи её до пары коротких строк.');
          if (!shortening) {
            shortening = true;
            return {
              outcome: 'denied',
              text: JSON.stringify({
                status: 'shorten_caption',
                hint: 'Это твоя подпись. Один раз вызови make_meme с тем же источником и двумя короткими строками до 40 знаков. Если сократить не получается, ответь самой шуткой текстом. Не проси участника сокращать и не вызывай рисование.',
              }),
            };
          }
        }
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
        // Повторная неудача вёрстки. Публикуем только проверенную шутку,
        // без вложения и без отметки об отправленном фото.
        if (photo === 'shorten')
          return { text, sourceIds: ids, current, modelWording: true, actionAnswer: { text } };
        const caption = 'Мем «' + top + ' / ' + bottom + '»';
        return {
          text: caption,
          sourceIds: ids,
          current,
          actionAnswer: { text: caption, meme: { photo, scene: storedScene(scene) } },
        };
      } catch {
        return decline('Не получилось подготовить мем. Могу пошутить текстом.');
      }
    },
  };
}
