import { availableChoices, shortThanks, asksRemoval } from '../tools/reply-actions';
import type { RuntimeTool } from '../tools/registry';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { actionsAllowed } from '../storage/action-guards';
import { pinMessage } from '../storage/pin-requests';
import { ownsReaction } from '../storage/reply-actions';
import { actionDenied, noArguments, type ActionContext } from './chat-action';
import { replyPublication } from './reply-publication';

export function reactionTools(ctx: ActionContext): RuntimeTool[] {
  const { question, scope, adapter, storage, capabilities } = ctx;
  const port = adapter.actions;
  if (!port) return [];
  const tools: RuntimeTool[] = [];
  const id = 'reply-' + scope.generation + '-' + question.id;
  if (!question.attachmentCount && !question.forwardedIds?.length && shortThanks(question.text)) {
    for (const form of ['reaction', 'sticker'] as const) {
      const choices = availableChoices(capabilities, form);
      if (!choices.length) continue;
      const react = form === 'reaction';
      tools.push({
        name: react ? 'react_to_message' : 'reply_sticker',
        access: 'write',
        requiredCapabilities: ['send', 'reply', form],
        description:
          (react
            ? 'Поставить одну реакцию на текущее сообщение'
            : 'Ответить на текущее сообщение одним доступным стикером') +
          ' вместо слов в ответ на короткую благодарность. Не для вопросов, поручений или ошибок. Не добавляй текст.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['label'],
          properties: { label: { type: 'string', enum: choices.map((item) => item.label) } },
        },
        async execute(args) {
          const item = choices.find((choice) => choice.label === args.label);
          if (!item || !shortThanks(question.text)) return actionDenied;
          const text = (react ? 'Реакция «' : 'Стикер «') + item.label + '»';
          return replyPublication(
            ctx,
            {
              question: question.id,
              target: question.id,
              operation: react ? 'react' : 'sticker',
              text,
              request: {
                id,
                purpose: 'reply',
                target: question.messageId,
                ...(react
                  ? { kind: 'react', reaction: item.id }
                  : { kind: 'sticker', sticker: item.id }),
              },
            },
            {
              fallback: 'Пожалуйста!',
              allow: async () => {
                const fresh = await adapter.capabilities({
                  chatId: scope.chatId,
                  userId: question.userId,
                });
                return (
                  fresh.context.chatId === scope.chatId &&
                  (!fresh.context.userId || fresh.context.userId === question.userId) &&
                  availableChoices(fresh, form).some(
                    (choice) => choice.id === item.id && choice.label === item.label,
                  )
                );
              },
            },
          );
        },
      });
    }
  }
  const target = question.replyToMessageId;
  if (!target || capabilities.support.reaction !== 'supported') return tools;
  const lifecycle = lifecycleBackend(storage);
  const find = () =>
    lifecycle.transaction(scope, (db) => pinMessage(db, scope, target, question.id - 1));
  const message = find();
  if (!message) return tools;
  const current = () =>
    find()?.id === message.id && actionsAllowed(storage, scope, [question.id, message.id]);
  const own = () => lifecycle.transaction(scope, (db) => ownsReaction(db, scope, message.id));
  if (own())
    tools.push({
      name: 'remove_reaction',
      access: 'write',
      requiredCapabilities: ['reaction'],
      parameters: noArguments,
      description:
        'По прямой просьбе снять собственную реакцию Пенька с реплики, на которую ответил участник.',
      async execute() {
        if (!asksRemoval(question.text) || !own() || !current()) return actionDenied;
        return replyPublication(
          ctx,
          {
            question: question.id,
            target: message.id,
            operation: 'remove',
            text: 'Снять свою реакцию',
            request: { id, kind: 'react', purpose: 'reply', target, reaction: 0 },
          },
          { fallback: 'Снять свою реакцию не удалось.', current, allow: async () => own() },
        );
      },
    });
  tools.push({
    name: 'reaction_count',
    access: 'read',
    requiredCapabilities: ['reaction'],
    parameters: noArguments,
    description:
      'Узнать общее число реакций на реплику, на которую ответил участник. Без списка людей и выводов о согласии.',
    async execute() {
      if (!current()) return actionDenied;
      const observed = await port.perform(
        scope,
        { id: id + '-count', kind: 'inspect', purpose: 'reply', target },
        () => current() && ctx.current(),
        ctx.signal,
      );
      if (
        observed.status !== 'confirmed' ||
        !Number.isSafeInteger(observed.reactions) ||
        observed.reactions! < 0 ||
        !current()
      )
        return { text: '{"status":"unavailable"}' };
      return {
        text: JSON.stringify({ total: observed.reactions }),
        sourceIds: [message.id],
        current,
      };
    },
  });
  return tools;
}
