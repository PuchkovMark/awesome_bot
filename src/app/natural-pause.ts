import type { AuthorizationContext } from '../contracts/index';
import type { createAuthorizationService } from '../core/authorization/service';
import { formatChatControl } from '../core/chat-control/service';
import type { ContextMessage } from '../storage/context-types';
import type { RouteMetadata } from '../storage/queue-types';
import type { RuntimeTool } from '../tools/registry';

type Control = Awaited<ReturnType<typeof createAuthorizationService>>['controlChat'];

/** Только уже адресованный боту ход. Модель не задаёт ни источник, ни длительность. */
export function naturalPause(
  route: RouteMetadata,
  message: ContextMessage,
  principal: AuthorizationContext,
  control: Control | undefined,
  current: () => boolean,
): RuntimeTool | undefined {
  const messageId = Number(message.messageId);
  if (
    !control ||
    principal.kind !== 'chat' ||
    !route.isGroupChat ||
    route.mode !== 'active' ||
    route.kind === 'initiative' ||
    route.kind === 'direct_message' ||
    route.voiceCommand ||
    message.senderBot !== false ||
    message.role !== 'user' ||
    message.purpose !== 'conversation' ||
    message.userId !== principal.userId ||
    message.chatId !== principal.chatId ||
    message.forwardedIds?.length ||
    (message.replyToMessageId && route.kind !== 'reply') ||
    !Number.isSafeInteger(messageId) ||
    messageId <= 0 ||
    String(messageId) !== message.messageId
  )
    return;
  const denied = { text: '{"error":"tool_denied"}', outcome: 'denied' } as const;
  return {
    name: 'pause_initiative',
    description:
      'Когда автор обращается к тебе и просит сейчас дать участникам поговорить без твоих самостоятельных реплик, поставь их на паузу на 15 минут. На обращения продолжай отвечать. При отрицании, цитате, обсуждении команды, другом или неясном адресате не вызывай. Не обещай иную длительность.',
    access: 'write',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, context) {
      if (Object.keys(args).length || context.authorization !== principal || !current())
        return denied;
      const command = { kind: 'pause' } as const;
      const decision = await control(principal, command, current, {
        sourceChatId: message.chatId,
        messageId,
        timestamp: message.timestamp,
      });
      if (!decision.allowed || !current()) return denied;
      const result = decision.value;
      const text = formatChatControl(principal.scope, command, result, Date.now());
      if (!text) return { text: JSON.stringify({ status: result.status, extended: false }) };
      return { text, actionAnswer: { text } };
    },
  };
}
