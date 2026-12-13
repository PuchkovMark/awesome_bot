import { standaloneImageSize, type GeneratedPhotoPublication } from '../contracts/image-generation';
import { photoOrderProblem } from '../contracts/photo-order';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import { imageGenerationTool } from '../tools/image-generation';
import { unquotedParts } from '../core/author-text';
import { describeImageLimit, type ImageGeneration } from './image-generation';

export function groupImageTool(
  work: QueueHandlerInput,
  source: number,
  request: string,
  generation: ImageGeneration,
  timezone: string,
) {
  const session = generation(work, source, true);
  let photo: GeneratedPhotoPublication | undefined;
  const tool = imageGenerationTool(async (description) => {
    const authorText = unquotedParts(request).join(' ');
    if (
      !authorText.trim() ||
      /(?:^|\s)(?:ты\s+)?(?:вообще\s+)?умеешь(?:\s+ли)?\s+(?:ты\s+)?(?:вообще\s+)?(?:рисовать|создавать|генерировать)/iu.test(
        authorText,
      ) ||
      /не\s+(?:рисуй|генерируй|создавай)/iu.test(authorText)
    )
      return JSON.stringify({
        status: 'not_ordered',
        reason: 'Это вопрос о возможности или отмена. Генерация не начиналась.',
      });
    const limit = photoOrderProblem(request, 1);
    if (limit) return JSON.stringify({ status: 'order_limit', reason: limit });
    if (!session.current()) return JSON.stringify({ status: 'unavailable' });
    if (!session.progress.read()) {
      const reserved = session.reserve([0]);
      if (reserved.kind !== 'ready')
        return JSON.stringify({
          status: reserved.kind,
          reason: describeImageLimit(reserved, timezone),
        });
    }
    const result = await session.generate(0, description, standaloneImageSize);
    if (result.kind === 'ready') {
      photo = session.progress.publication(result.photo);
      return JSON.stringify({
        status: 'ready',
        result: 'Рисунок готов и будет приложен к ответу. Напиши краткую подпись в своей манере.',
      });
    }
    return JSON.stringify({
      status: result.kind,
      reason:
        result.kind === 'rejected'
          ? 'Генератор отклонил запрос. Более точная причина неизвестна.'
          : result.kind === 'unknown'
            ? 'Генерация началась, её результат пока не подтверждён.'
            : 'Генерация недоступна.',
    });
  });
  return { tool, current: session.current, publication: () => photo };
}
