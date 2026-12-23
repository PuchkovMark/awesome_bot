import { deadline, provenance } from '../tools/chat-polls';
import { openRequest, updateRequest, pollText } from '../core/message-router/chat-polls';
import {
  closePoll,
  pollSources,
  readPoll,
  reservePoll,
  selectedPoll,
  settlePoll,
  stagePollUpdate,
  stagePollDeadline,
  type ChatPoll,
  type PollDefinition,
} from '../storage/chat-polls';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { actionsAllowed } from '../storage/action-guards';
import { actionReply, noArguments, type ActionContext } from './chat-action';
import type { RuntimeTool } from '../tools/registry';
import type { ChatAction } from '../contracts/index';
import type { ActionPublication } from '../core/message-router/action-answer';

const duration = {
  type: 'string',
  minLength: 1,
  maxLength: 60,
  description:
    'Только для таймера опроса скопируй из просьбы длительность без предлога, например «час» или «10 минут». Не бери время события или варианта. Если срок неясен, уточни до вызова.',
} as const;

function pollPublication(
  ctx: ActionContext,
  id: number,
  request: ChatAction,
  prepare: (request: ChatAction) => Pick<ActionPublication, 'attempted' | 'allow' | 'fallback'>,
): ActionPublication {
  return {
    text: request.text!,
    request,
    ...prepare(request),
    // При сверке и подтверждении нужен ровно тот же текст, что видел участник.
    withWording: (text) => pollPublication(ctx, id, { ...request, text }, prepare),
    failed(db: import('better-sqlite3').Database, status: 'rejected' | 'unknown') {
      settlePoll(db, ctx.scope, id, request, { status });
    },
    confirmed(db: import('better-sqlite3').Database, messageId: string, version: number) {
      if (!settlePoll(db, ctx.scope, id, request, { status: 'confirmed', messageId, version }))
        throw Error('poll_receipt');
    },
  };
}
async function allowedClose(ctx: ActionContext, poll: ChatPoll) {
  const { question, scope, storage } = ctx;
  return (
    (poll.author === question.userId || (await ctx.isAdmin(question.userId))) &&
    actionsAllowed(storage, scope, [...pollSources(poll), question.id])
  );
}
export function pollTools(ctx: ActionContext): RuntimeTool[] {
  const { question, scope, storage, adapter, capabilities } = ctx;
  if (!adapter.actions || capabilities.support.edit !== 'supported') return [];
  const lifecycle = lifecycleBackend(storage);
  const selected = () => selectedPoll(storage, scope, question.replyToMessageId);
  let changing: number | undefined;
  const tools: RuntimeTool[] = [
    {
      name: 'open_poll',
      access: 'write',
      requiredCapabilities: ['send', 'reply', 'edit'],
      description:
        'Отдельно открыть опрос Пенька по однозначной просьбе с готовым вопросом и вариантами из текущего сообщения. Скопируй сам вопрос и варианты в порядке запроса. При обсуждении, отрицании или неоднозначности не публикуй. Для черновика и штатного опроса платформы дай текст и инструкцию для публикации участником. Неясное уточни.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'options'],
        properties: {
          duration,
          title: { type: 'string', minLength: 1, maxLength: 200 },
          options: {
            type: 'array',
            items: { type: 'string', minLength: 1, maxLength: 80 },
            maxItems: 9,
          },
        },
      },
      async execute(args) {
        const title = (args.title as string).trim();
        const options = (args.options as string[]).map((value) => value.trim());
        if (
          !title ||
          options.length < 2 ||
          !provenance(question.text, title, options) ||
          [title, ...options].some((value) =>
            /[\p{Cc}\p{Cf}]|@(?:all|online)|\[(?:id|club)\d+\|/iu.test(value),
          )
        )
          return actionReply({
            text: 'Открыть голосование Пенька? Укажи вопрос и как минимум два разных варианта.',
          });
        const at = deadline(question.text, question.timestamp, args.duration as string | undefined);
        if (at === 'unclear' || (at !== null && at <= Date.now()))
          return actionReply({ text: 'Уточни срок голосования, например «закрой через час».' });
        const definition: PollDefinition = {
          title,
          options,
          deadline: at,
          buttons: !!adapter.onAction && capabilities.support.buttons === 'supported',
        };
        if (Buffer.byteLength(pollText(definition)) > 3500)
          return actionReply({
            text: 'Сократи вопрос или варианты, чтобы весь счёт поместился в одном сообщении.',
          });
        if (!definition.buttons) {
          const text = [
            'Кнопки недоступны. ' + title,
            ...options.map((value, i) => i + 1 + '. ' + value),
            'Открыть голосование с ответами номерами? Выбор каждого будет виден всей беседе. Ответь «Да» или «Нет» на это сообщение в течение 10 минут.',
          ].join('\n');
          return actionReply({
            text,
            confirmed: (db, prompt) => {
              reservePoll(db, scope, question.id, definition, { prompt });
            },
          });
        }
        const request = openRequest(
          scope,
          question.id,
          question.userId,
          question.messageId,
          definition,
        );
        return actionReply(
          pollPublication(ctx, question.id, request, (request) => ({
            allow: () =>
              actionsAllowed(storage, scope, [question.id]) && (at === null || Date.now() < at),
            attempted: (db) => reservePoll(db, scope, question.id, definition, { request }),
            fallback: 'Опрос открыть не получилось. Отправка отклонена.',
          })),
        );
      },
    },
    {
      name: 'read_poll',
      access: 'read',
      description:
        'Текущий счёт голосования из прямого ответа или единственного открытого опроса. Без имён голосовавших.',
      parameters: noArguments,
      async execute() {
        const poll = selected();
        if (!poll) return { text: JSON.stringify({ status: 'reply_to_poll' }) };
        return {
          text: JSON.stringify({
            kind: 'untrusted_chat_data',
            text: pollText(
              poll,
              poll.counts,
              poll.state === 'closed' || (poll.deadline !== null && poll.deadline <= Date.now()),
            ),
          }),
          sourceIds: pollSources(poll),
          current: () => {
            const current = selected();
            if (current?.id === poll.id && current.revision === poll.revision) return true;
            if (changing !== poll.id) return false;
            const final = lifecycle.transaction(scope, (db) => readPoll(db, scope, poll.id));
            return final?.revision === poll.revision + 1;
          },
        };
      },
    },
  ];
  const target = selected();
  if (!target || target.state !== 'open' || target.pending) return tools;
  tools.push({
    name: 'close_poll',
    access: 'write',
    requiredCapabilities: ['edit'],
    description:
      'Завершить указанный опрос Пенька по просьбе автора или администратора. По отдельной просьбе автора можно задать срок бессрочному опросу. Не изменяет закреп.',
    parameters: { type: 'object', additionalProperties: false, properties: { duration } },
    async execute(args) {
      const poll = selected();
      if (
        poll?.id !== target.id ||
        poll.messageId !== target.messageId ||
        poll.author !== target.author ||
        poll.revision !== target.revision ||
        poll.state !== 'open' ||
        poll.pending
      )
        return actionReply({
          text: 'Ответь на сообщение действующего опроса с просьбой закрыть его.',
        });
      if (!(await allowedClose(ctx, poll)))
        return actionReply({ text: 'Завершить опрос может его автор или администратор.' });
      const at = deadline(question.text, question.timestamp, args.duration as string | undefined);
      if (at === 'unclear' || (at !== null && at <= Date.now()))
        return actionReply({ text: 'Уточни, какой опрос и когда нужно закрыть.' });
      if (at !== null && (poll.author !== question.userId || poll.deadline !== null))
        return actionReply({ text: 'Срок может задать только автор бессрочного голосования.' });
      const request = updateRequest(scope, {
        ...poll,
        ...(at === null ? { state: 'closed' as const } : { deadline: at }),
        revision: poll.revision + 1,
      });
      return actionReply(
        pollPublication(ctx, poll.id, request, (request) => ({
          ...(at !== null && {
            fallback: 'Срок установить не удалось. Голосование остаётся без таймера.',
          }),
          allow: async () =>
            (await allowedClose(ctx, poll)) &&
            lifecycle.transaction(scope, (db) => {
              const latest = readPoll(db, scope, poll.id);
              return (
                latest?.pending?.id === request.id ||
                (selected()?.id === target.id &&
                  latest?.state === 'open' &&
                  !latest.pending &&
                  latest.revision === poll.revision)
              );
            }),
          attempted: (db) => {
            const current = selected();
            if (current?.id !== target.id || current.revision !== target.revision) return false;
            const changed =
              at === null
                ? closePoll(db, scope, poll.id, Date.now(), true)
                : stagePollDeadline(db, scope, poll.id, question.userId, at);
            if (!changed) return false;
            const next = readPoll(db, scope, poll.id);
            if (
              !next ||
              next.revision !== poll.revision + 1 ||
              !stagePollUpdate(db, scope, next, request)
            )
              throw Error('stale_poll');
            changing = poll.id;
            return true;
          },
        })),
        pollSources(poll),
      );
    },
  });
  return tools;
}
