import { applyConversationCommand } from '../storage/private-contexts';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ConnectionScope, IncomingMessage, AuthorizationContext } from '../contracts/index';
import type { RouterOptions } from '../core/message-router/service';
import { commandAccess } from '../core/message-router/command-boundary';
import type { StoredMessage } from '../storage/types';
import { withVkCommandDelivery } from '../channels/vk/command-delivery';
import { vkLocalId } from '../channels/vk/outbound';

// Служебные обработчики запускают публикацию асинхронно. Сохраняем срок жизни задания до её завершения.
const publications = new AsyncLocalStorage<Promise<unknown>[]>();
export function trackCommandPart(result: Promise<unknown>) {
  publications.getStore()?.push(result);
}
export interface CommandDispatch {
  scope: ConnectionScope;
  actor: AuthorizationContext;
  source: StoredMessage;
  group: boolean;
  syntax: string;
  current: () => boolean;
  parent?: StoredMessage;
  confirmedSource?: number;
  observing?: () => boolean;
}
export async function dispatchCommand(
  router: RouterOptions,
  groupId: number,
  call: CommandDispatch,
  privateRequest?: (
    message: import('../channels/vk/normalize').VkIncoming,
    current: () => boolean,
  ) => Promise<void> | undefined,
) {
  const { scope, actor, source, group, syntax, current, parent } = call;
  const sender = vkLocalId(source.userId);
  if (
    !sender ||
    !current() ||
    actor.userId !== source.userId ||
    source.chatId !== scope.chatId ||
    source.senderBot !== false ||
    source.forwardedSources?.length
  )
    return false;
  const message: IncomingMessage = {
    kind: 'message',
    userId: source.userId,
    chatId: scope.chatId,
    messageId: source.messageId,
    timestamp: source.timestamp,
    authorName: source.authorName,
    isGroupChat: group,
    isBot: false,
    isAdmin: 'unknown',
    isMentioned: group,
    isReplyToBot: parent?.role === 'assistant',
    text: syntax,
    attachments: source.attachmentMetadata ?? [],
    ...(parent && {
      replyToMessageId: parent.messageId,
      replyAuthorId: parent.userId,
      replyAddress: parent.role === 'user' ? ('other' as const) : ('bot' as const),
    }),
  };
  if (!group && privateRequest) {
    if (scope.chatId !== source.userId) return false;
    const operation = await withVkCommandDelivery(
      groupId,
      sender,
      Number(source.messageId),
      async () => {
        const result = privateRequest(
          {
            peerId: sender,
            authorId: sender,
            cmid: Number(source.messageId),
            timestamp: source.timestamp,
            text: syntax,
            isMentioned: false,
            attachments: message.attachments,
            hasReply: !!parent,
            reply: parent
              ? {
                  cmid: Number(parent.messageId),
                  authorId: vkLocalId(parent.userId),
                  date: parent.timestamp,
                }
              : undefined,
          },
          current,
        );
        if (!result) return false;
        await result;
        return true;
      },
    );
    if (operation) return true;
  }
  const action = router.recognizeCommand?.(message, parent?.role === 'user', scope);
  if (!action || !router.executeCommand) return false;
  const grant = await commandAccess(router.authorization, actor, scope, message, action);
  if (!grant.allowed || !current()) return false;
  const send = router.executeCommand;
  const jobs: Promise<unknown>[] = [];
  return publications.run(jobs, () =>
    withVkCommandDelivery(groupId, sender, Number(source.messageId), async () => {
      if (
        action.conversation &&
        router.onConversation &&
        !group &&
        scope.chatId === source.userId
      ) {
        const conversation = action.conversation;
        const result = lifecycleBackend(router.storage).transaction(scope, (db) => {
          // Подтверждение и исходная голосовая просьба составляют одну
          // служебную операцию. Обе записи остаются в журнале вне материала для сжатия.
          const mark = db.prepare(
            "UPDATE messages SET purpose='service_notice' WHERE id=? AND chat_id=? AND user_id=? AND role='user' AND purpose='conversation' AND sender_bot=0 AND forwarded_sources IS NULL",
          );
          if (mark.run(source.id, scope.chatId, source.userId).changes !== 1) return;
          if (call.confirmedSource !== undefined)
            mark.run(call.confirmedSource, scope.chatId, source.userId);
          return applyConversationCommand(
            db,
            scope,
            source.id,
            source.userId,
            conversation,
            Date.now(),
          );
        });
        if (!result) return false;
        router.onConversation(scope, message, result, current);
      } else await send(actor, message, current, false, action, call.observing ?? current);
      for (const part of jobs) await part;
      return true;
    }),
  );
}
