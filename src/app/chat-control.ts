import { parseBirthdayControl, describeSchedule } from '../core/birthdays/settings';
import { birthdayDelivery } from '../storage/birthday-delivery';
import { createQuestionnaireEditor } from './questionnaire-editor';
import type { createVkChannel } from '../channels/vk/channel';
import {
  isVkGroupChat,
  normalizeVkIncoming,
  vkChatId,
  type VkIncoming,
} from '../channels/vk/normalize';
import { commandInput } from './command-help';
import type { AuthorizationContext, ChatId, IncomingMessage, UserId } from '../contracts/index';
import { chatControlAction, parseChatControl } from '../core/chat-control/commands';
import { formatChatControl } from '../core/chat-control/service';
import type { createAuthorizationService } from '../core/authorization/service';
import type { createLifecycleService } from '../core/lifecycle/service';
import { createTraceDiagnostics } from '../core/response-tracing/diagnostics';
import { chatControlStore } from '../storage/chat-control-store';
import type { Storage } from '../storage/index';

export function createChatControlHandlers(options: {
  readonly storage: Storage;
  readonly authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  readonly lifecycle: ReturnType<typeof createLifecycleService>;
  readonly channel: Pick<
    ReturnType<typeof createVkChannel>,
    'replyPrivateControl' | 'replyGroupControl' | 'deliverGroupControl'
  >;
  readonly ownerId: UserId;
  readonly group: (chatId: ChatId) => boolean;
  readonly signal: AbortSignal;
  readonly track: (work: Promise<unknown>) => void;
}) {
  const { authorization, lifecycle, channel, ownerId, signal } = options;
  const controls = chatControlStore(options.storage);
  const schedule = birthdayDelivery(options.storage);
  function withSchedule(
    scope: import('../contracts/index').ConnectionScope,
    kind: string,
    reply: string | undefined,
  ) {
    if (kind !== 'settings' || !reply) return reply;
    return reply + '\n' + describeSchedule(schedule.read(scope), controls.read(scope).timezone);
  }
  const questionnaire = createQuestionnaireEditor(options);
  const diagnostics = createTraceDiagnostics({ storage: options.storage, authorization });

  function formatPrivate(
    scope: import('../contracts/index').ConnectionScope,
    command: import('../core/chat-control/commands').ChatControlCommand,
    result: import('../core/chat-control/service').ChatControlResult,
  ) {
    return command.kind === 'invitation' &&
      command.enabled &&
      result.state.invitationEnabledAt !== null
      ? questionnaire.invitationPrivate(scope)
      : withSchedule(
          scope,
          command.kind,
          formatChatControl(scope, command, result, Date.now(), true),
        );
  }
  return {
    formatPrivate,
    editor: questionnaire,
    birthday: (message: IncomingMessage) =>
      message.isGroupChat &&
      message.isBot === false &&
      !message.hasForwarded &&
      !!parseBirthdayControl(message.text),
    recognize(message: IncomingMessage, replyToOther?: boolean) {
      if (!message.isGroupChat || message.isBot !== false) return null;
      const birthday = !message.hasForwarded && !replyToOther && parseBirthdayControl(message.text);
      if (birthday)
        return birthday.kind === 'edit'
          ? ({ action: 'chat.configure', minimumRole: 'admin' } as const)
          : ({ action: 'commands.read', minimumRole: 'member' } as const);
      const request = parseChatControl(message.text, 'group');
      if (!request) return null;
      if (typeof request.command === 'string')
        return { action: 'chat.configure', minimumRole: 'admin' } as const;
      if (request.command.kind === 'pause' && replyToOther) return null;
      if (
        ['greeting', 'invitation', 'greetingHelp', 'invitationHelp'].includes(
          request.command.kind,
        ) &&
        (replyToOther || message.hasForwarded)
      )
        return null;
      return chatControlAction(request.command);
    },
    async execute(
      context: AuthorizationContext,
      message: IncomingMessage,
      isCurrent: () => boolean,
      observing = isCurrent,
    ) {
      const birthday = parseBirthdayControl(message.text);
      if (birthday) {
        if (!message.isGroupChat || message.isBot !== false || message.hasForwarded || !isCurrent())
          return;
        const scope = context.scope;
        let state = schedule.read(scope);
        const permission = birthday.kind === 'edit' ? 'chat.configure' : 'commands.read';
        if (birthday.kind === 'edit') {
          const event = {
            sourceChatId: message.chatId,
            messageId: Number(message.messageId),
            timestamp: message.timestamp,
          };
          if (!Number.isSafeInteger(event.messageId) || event.messageId < 1) return;
          let changed = false;
          const decision = await authorization.controlChat(
            context,
            { kind: 'settings' },
            isCurrent,
            event,
            () => {
              const saved = schedule.change(
                scope,
                context.userId,
                event,
                birthday.edit,
                Date.now(),
              );
              if (saved) {
                state = saved;
                changed = true;
              }
            },
          );
          if (!decision.allowed || !changed) return;
        } else if (!(await authorization.check(context, permission)).allowed) return;
        const timezone = controls.read(scope).timezone;
        const current = () =>
          isCurrent() &&
          controls.read(scope).enabled &&
          controls.read(scope).timezone === timezone &&
          schedule.read(scope).revision === state.revision;
        const reply =
          describeSchedule(state, timezone) +
          (birthday.kind === 'help'
            ? '\nУкажите «включить», «выключить» или «время 09:00».'
            : state.enabledAt === null
              ? ''
              : '\nДля личного отказа скажите «Пенёк, не поздравляй меня».');
        options.track(
          channel.replyGroupControl(scope, reply, {
            signal,
            isCurrent: current,
            allow: async () =>
              current() && (await authorization.check(context, permission)).allowed && current(),
          }),
        );
        return;
      }
      const request = parseChatControl(message.text, 'group');
      if (!request || typeof request.command === 'string') return;
      const command = request.command;
      if (command.kind === 'questionnaire' || command.kind === 'questionnaireEdit')
        return questionnaire.show(
          context,
          message,
          isCurrent,
          command.kind === 'questionnaireEdit',
        );
      const messageId =
        command.kind === 'greeting' ||
        command.kind === 'invitation' ||
        command.kind === 'off' ||
        command.kind === 'pause'
          ? Number(message.messageId)
          : undefined;
      if (
        messageId !== undefined &&
        (!Number.isSafeInteger(messageId) ||
          messageId < 1 ||
          String(messageId) !== message.messageId)
      )
        return;
      const event =
        messageId === undefined
          ? undefined
          : { sourceChatId: message.chatId, messageId, timestamp: message.timestamp };
      const result = await authorization.controlChat(context, command, isCurrent, event);
      if (!result.allowed || !result.value.state.enabled) return;
      const reply = withSchedule(
        context.scope,
        command.kind,
        formatChatControl(context.scope, command, result.value, Date.now()),
      );
      if (reply) {
        // Включение молчаливого режима останавливает обычное задание, в том
        // числе то, из которого пришла команда. Проверяем новую ревизию и права.
        const active = command.kind === 'mode' && command.mode === 'silent' ? observing : isCurrent;
        const current = () => {
          if (signal.aborted || !active()) return false;
          const latest = controls.read(context.scope);
          return latest.enabled && latest.responseRevision === result.value.state.responseRevision;
        };
        if (
          command.kind === 'invitation' &&
          command.enabled &&
          result.value.state.invitationEnabledAt !== null
        )
          return questionnaire.confirmInvitation(
            context,
            () => current() && controls.read(context.scope).invitationEnabledAt !== null,
          );
        options.track(
          channel.replyGroupControl(context.scope, reply, {
            signal,
            isCurrent: current,
            async allow() {
              return (
                current() &&
                (await authorization.check(context, chatControlAction(command).action)).allowed &&
                current()
              );
            },
          }),
        );
      }
    },
    ownerToggle(message: VkIncoming, groupId: number) {
      if (message.authorId <= 0 || vkChatId(message.authorId) !== ownerId || signal.aborted) return;
      if (isVkGroupChat(message.peerId)) {
        const candidate = commandInput(
          normalizeVkIncoming(message, groupId, { isBot: false }),
          groupId,
        );
        const request = parseChatControl(candidate.text, 'group');
        if (typeof request?.command === 'object' && request.command.kind === 'off')
          return { target: vkChatId(message.peerId), enabled: false };
        return;
      }
      if (
        message.peerId !== message.authorId ||
        message.isMentioned ||
        message.reply ||
        message.hasForwarded
      )
        return;
      const request = parseChatControl(message.text, 'private');
      if (
        request?.target &&
        typeof request.command === 'object' &&
        (request.command.kind === 'off' || request.command.kind === 'on')
      )
        return {
          target: request.target.chatId,
          generation: request.target.generation,
          enabled: request.command.kind === 'on',
        };
    },
    privateCommand(message: VkIncoming, current: () => boolean) {
      if (isVkGroupChat(message.peerId)) return undefined;
      const request = parseChatControl(message.text, 'private');
      if (!request) return undefined;
      if (
        message.peerId !== message.authorId ||
        message.authorId <= 0 ||
        message.isMentioned ||
        message.reply
      )
        return Promise.resolve();
      const sender = vkChatId(message.authorId);
      const command = request.command;
      if (command !== 'explain' && sender !== ownerId) return Promise.resolve();
      return (async () => {
        const target = request.target;
        if (!target || command === 'invalid' || !current() || signal.aborted) return;
        const toggle = command !== 'explain' && (command.kind === 'on' || command.kind === 'off');
        if (toggle && message.hasForwarded) return;
        if (!options.group(target.chatId) && !(toggle && /^vk:[1-9]\d*$/.test(target.chatId)))
          return;
        const pausedEnabled =
          toggle && sender === ownerId
            ? lifecycle.setPausedEnabled(target, sender, command.kind === 'on', {
                sourceChatId: sender,
                messageId: message.cmid,
                timestamp: message.timestamp,
              })
            : undefined;
        if (pausedEnabled !== undefined) {
          await channel.replyPrivateControl(
            sender,
            pausedEnabled ? 'Бот включён.' : 'Бот выключен.',
            {
              signal,
              isCurrent: current,
              allow: async () => current(),
            },
          );
          return;
        }
        const scope = lifecycle.admissionScope(target.chatId);
        if (scope.generation !== target.generation) return;
        const state = controls.read(scope);
        const isCurrent = () => {
          if (signal.aborted || !current() || !lifecycle.isAdmissionCurrent(scope)) return false;
          if (sender === ownerId) return true;
          const latest = controls.read(scope);
          return latest.enabled && latest.responseRevision === state.responseRevision;
        };
        if (!isCurrent()) return;
        const context = authorization.context({
          scope,
          userId: sender,
          kind: sender === ownerId ? 'owner' : 'chat',
        });
        if (command === 'explain') {
          const result = await diagnostics.explain(context);
          if (!result.allowed) return;
          const answer = result.value;
          await channel.replyPrivateControl(
            sender,
            answer?.text ?? 'В этой беседе нет доступной сводки доставленного ответа.',
            {
              signal,
              isCurrent,
              async allow() {
                if (!isCurrent()) return false;
                if (!answer)
                  return (await authorization.check(context, 'diagnostics.read')).allowed;
                const fresh = await diagnostics.explain(context, answer.jobId);
                return fresh.allowed && fresh.value !== null;
              },
            },
          );
          return;
        }
        const result = await authorization.controlChat(context, command, isCurrent, {
          sourceChatId: vkChatId(message.peerId),
          messageId: message.cmid,
          timestamp: message.timestamp,
        });
        if (!result.allowed) return;
        const reply = formatPrivate(scope, command, result.value);
        if (reply)
          await channel.replyPrivateControl(sender, reply, {
            signal,
            isCurrent,
            async allow() {
              return isCurrent();
            },
          });
      })();
    },
  };
}
