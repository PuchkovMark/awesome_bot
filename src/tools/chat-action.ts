import type {
  AuthorizationContext,
  CapabilitySnapshot,
  ChannelAdapter,
  ConnectionScope,
  UserId,
} from '../contracts/index';
import type { Storage } from '../storage/index';
import type { ContextMessage } from '../storage/context-types';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { readChatControl } from '../storage/chat-control-store';
import { historySourcesVisible } from '../storage/history-retention-store';
import { toolAuthorization } from './authorization';
import type { RuntimeTool, ToolReply } from './registry';
import type { ActionPublication } from '../core/message-router/action-publication';

export interface ActionContext {
  storage: Storage;
  scope: ConnectionScope;
  question: ContextMessage;
  principal: AuthorizationContext;
  adapter: ChannelAdapter;
  capabilities: CapabilitySnapshot;
  timezone: string;
  signal: AbortSignal;
  author: (ref: string) => UserId | undefined;
  message: (ref: string) => number | undefined;
  current: () => boolean;
  isAdmin: (user: UserId) => Promise<boolean>;
}

export function actionsAllowed(
  storage: Storage,
  scope: ConnectionScope,
  ids: readonly number[] = [],
) {
  try {
    return lifecycleBackend(storage).transaction(scope, (db) => {
      const state = readChatControl(db, scope.chatId);
      return (
        state.enabled &&
        state.mode !== 'silent' &&
        (state.pausedUntil ?? 0) <= Date.now() &&
        historySourcesVisible(db, scope.chatId, [...new Set(ids)])
      );
    });
  } catch {
    return false;
  }
}
export const actionDenied = { text: '{"error":"tool_denied"}', outcome: 'denied' } as const;

export function actionReply(
  actionAnswer: ActionPublication,
  sourceIds: readonly number[] = [],
  current?: () => boolean,
): ToolReply {
  return {
    text: JSON.stringify({ status: 'prepared' }),
    actionAnswer,
    sourceIds,
    ...(current && { current }),
  };
}

/** Повторяем проверку получателя внутри инструмента, после разрешения каталога. */
export function guardedChatTool(context: ActionContext, tool: RuntimeTool): RuntimeTool {
  return {
    ...tool,
    async execute(args, input, call, fits) {
      const auth = toolAuthorization(input);
      const { scope, question, storage, adapter } = context;
      if (
        !auth.allowed ||
        auth.value !== context.principal ||
        input.adapter !== adapter ||
        input.userId !== question.userId ||
        auth.value.scope !== scope ||
        question.chatId !== scope.chatId ||
        question.purpose !== 'conversation' ||
        question.role !== 'user' ||
        question.senderBot !== false ||
        !context.current() ||
        !actionsAllowed(storage, scope, [question.id])
      )
        return actionDenied;
      if (tool.requiredCapabilities?.length) {
        const caps = await adapter.capabilities({ chatId: scope.chatId, userId: question.userId });
        if (
          caps.context.chatId !== scope.chatId ||
          (caps.context.userId && caps.context.userId !== question.userId) ||
          !tool.requiredCapabilities.every((name) => caps.support[name] === 'supported') ||
          !context.current() ||
          !actionsAllowed(storage, scope, [question.id])
        )
          return actionDenied;
      }
      return tool.execute(args, input, call, fits);
    },
  };
}

export const noArguments = { type: 'object', additionalProperties: false, properties: {} } as const;
