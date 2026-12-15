import { cardTools } from './reply-cards';
import { correctionTools } from './reply-correction';
import { reactionTools } from './reply-actions';
import { pinTools } from './chat-pins';
import { pollTools } from './chat-polls';
import { attachmentTools } from './chat-attachments';
import { guardedChatTool, type ActionContext } from './chat-action';
import type { RuntimeTool } from '../tools/registry';

export function chatActionTools(ctx: ActionContext): RuntimeTool[] {
  const { capabilities, scope, question, adapter } = ctx;
  if (
    !adapter.actions ||
    capabilities.context.chatId !== scope.chatId ||
    (capabilities.context.userId !== undefined &&
      capabilities.context.userId !== question.userId) ||
    question.role !== 'user' ||
    question.senderBot !== false ||
    question.purpose !== 'conversation'
  )
    return [];
  return [
    ...attachmentTools(ctx),
    ...pollTools(ctx),
    ...pinTools(ctx),
    ...reactionTools(ctx),
    ...correctionTools(ctx),
    ...cardTools(ctx),
  ].map((tool) => guardedChatTool(ctx, tool));
}
