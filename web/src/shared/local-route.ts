import { vkId, type CabinetTarget } from '../../../src/contracts/cabinet-bot';
import type { ReportSection } from '../../../src/contracts/cabinet-report-section';

export type LocalRoute = CabinetTarget & { section: 'members' | ReportSection };
export function localRoute(hash: string): LocalRoute | undefined {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  const chatId = fields.get('chat');
  if (['chat', 'generation', 'section'].some((key) => fields.getAll(key).length !== 1)) return;
  const rawGeneration = fields.get('generation')!;
  if (!/^[1-9][0-9]*$/.test(rawGeneration)) return;
  const generation = Number(rawGeneration);
  const section = fields.get('section');
  if (
    vkId(chatId) &&
    Number.isSafeInteger(generation) &&
    generation > 0 &&
    (section === 'members' || section === 'activity' || section === 'tokens')
  )
    return { chatId, generation, section };
}
export function localHash(route?: LocalRoute) {
  return route
    ? '#' +
        new URLSearchParams({
          chat: route.chatId,
          generation: String(route.generation),
          section: route.section,
        })
    : '';
}

export function invalidLocalRoute(hash: string) {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  return ['chat', 'generation', 'section'].some((key) => fields.has(key)) && !localRoute(hash);
}
