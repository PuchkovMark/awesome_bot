import type { QueueHandlerInput } from '../core/chat-queue/types';
import type { ContextMessage } from '../storage/context-types';
import type { UserId } from '../contracts/index';
import type { DocumentOrder } from '../contracts/document-operation';
import type { RuntimeTool } from '../tools/registry';
import { vkMentionCommand } from '../channels/vk/normalize';
import { explicitOrder } from './command-help';

export interface MediaAccess {
  readonly groupId: number;
  authorized(scope: QueueHandlerInput['scope'], userId: UserId): Promise<boolean>;
}

export function ownText(work: QueueHandlerInput, message: ContextMessage) {
  return !(
    !work.route ||
    work.route.kind === 'initiative' ||
    work.voiceTranscript !== undefined ||
    work.voiceAnswer ||
    message.role !== 'user' ||
    message.senderBot !== false ||
    message.id !== work.messageId ||
    work.scope.chatId !== message.chatId ||
    message.forwardedIds?.length ||
    message.forwardedSources?.length ||
    !work.isCurrent() ||
    work.signal.aborted
  );
}

export function ownOrder(work: QueueHandlerInput, message: ContextMessage, groupId: number) {
  if (!ownText(work, message)) return;
  return explicitOrder(vkMentionCommand(message.text, groupId) ?? message.text);
}

export const documentOrderKey = 'document-order-v1';

export function documentOperation(work: QueueHandlerInput, current: () => boolean) {
  let order: DocumentOrder | undefined;
  const tool: RuntimeTool = {
    name: 'document_operation',
    description:
      'По просьбе автора обработай документ или создай презентацию. item — номер файла, usePhoto — своё фото, webPhotos — поиск, drawings — запрос рисунков, attachPhoto — показать фото в чате.',
    access: 'write',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['operation'],
      properties: {
        operation: { type: 'string', enum: ['summary', 'presentation', 'convert', 'edit'] },
        formats: { type: 'array', maxItems: 2, items: { type: 'string', enum: ['docx', 'pdf'] } },
        item: { type: 'integer', minimum: 1 },
        output: { type: 'string', enum: ['text', 'md', 'txt'] },
        sections: { type: 'boolean' },
        slides: { type: 'integer', minimum: 1, maximum: 14 },
        usePhoto: { type: 'boolean' },
        webPhotos: { type: 'boolean' },
        drawings: { type: 'boolean' },
        attachPhoto: { type: 'boolean' },
        links: { type: 'string', enum: ['reply', 'slides', 'none'] },
      },
    },
    async execute(args) {
      if (
        order ||
        !current() ||
        work.voiceTranscript !== undefined ||
        work.voiceAnswer ||
        !work.route ||
        work.route.kind === 'initiative'
      )
        return { text: 'Операция недоступна.', outcome: 'denied' };
      const selected = args as unknown as DocumentOrder;
      if (selected.formats && selected.formats.length !== new Set(selected.formats).size)
        return { text: 'Уточни формат.', outcome: 'denied' };
      order = selected;
      const text = 'Проверю доступ к материалам.';
      return { text, actionAnswer: { text } };
    },
  };
  return { tool, order: () => order };
}
