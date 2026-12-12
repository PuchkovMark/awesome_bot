import { vkId, type CabinetTarget } from '../../src/contracts/cabinet-bot';
import type { ReportSection } from '../../src/contracts/cabinet-report-section';

export type LocalRoute = CabinetTarget & { section: 'members' | ReportSection };
export function localRoute(hash: string): LocalRoute | undefined {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  const chatId = fields.get('chat');
  const generation = Number(fields.get('generation'));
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
