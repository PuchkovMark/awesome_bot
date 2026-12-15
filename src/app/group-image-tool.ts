import type { QueueHandlerInput } from '../core/chat-queue/types';
import { imageGenerationTool } from '../tools/image-generation';
import type { RuntimeTool } from '../tools/registry';
import type { ImageGeneration } from './image-generation';

/** Решение модели даёт только черновик. Расход разрешает сам автор отдельным заказом. */
export function groupImageTool(
  work: QueueHandlerInput,
  source: number,
  generation: ImageGeneration,
) {
  const session = generation(work, source, true);
  const current = () =>
    work.voiceTranscript === undefined && !work.voiceAnswer && session.current();
  const draft = imageGenerationTool(
    async (description) =>
      'Для одного платного рисунка отправь команду с подтверждённым описанием.\n/нарисуй ' +
      description,
  );
  const tool: RuntimeTool = {
    ...draft,
    description:
      'По прямой просьбе автора подготовь описание одного нового рисунка для подтверждения. Этот инструмент не рисует и не списывает лимит. Для вопроса или отмены не вызывай.',
    async execute(args, context, call) {
      if (!current()) return { text: 'Недоступно.', outcome: 'denied' };
      const reply = await draft.execute(args, context, call);
      if (reply.outcome === 'denied' || !current()) return { text: reply.text, outcome: 'denied' };
      return { ...reply, actionAnswer: { text: reply.text } };
    },
  };
  return { tool, current };
}
