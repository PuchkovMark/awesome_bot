import type { UserId } from '../../../src/contracts/identifiers';
import { vkId, type CabinetTarget } from '../../../src/contracts/cabinet-bot';
import type { ReportSection } from '../../../src/contracts/cabinet-report-section';
export const editors = [
  'reminders',
  'polls',
  'pins',
  'welcome',
  'passport',
  'behavior',
  'rights',
  'memory',
] as const;
export type Editor = (typeof editors)[number];
export type LocalSection =
  'overview' | 'conversation' | 'members' | ReportSection | Editor | 'controls';
export type Section = LocalSection | 'details' | 'budget' | 'diagnostics';
export type LocalRoute = CabinetTarget & { section: LocalSection; member?: UserId };
export type OwnerRoute = CabinetTarget & { view: 'owner'; section: Section; member?: UserId };
export type View = 'owner' | 'local';
export type Location = LocalRoute | OwnerRoute | { view: View; section: 'list' | 'mine' };
export function isEditor(key: string): key is Editor {
  return editors.some((name) => name === key);
}
export function localRoute(hash: string): Location | undefined {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  if (
    [...fields.keys()].some(
      (key) =>
        !['chat', 'generation', 'section', 'view', 'member'].includes(key) ||
        fields.getAll(key).length !== 1,
    )
  )
    return;
  const view = fields.get('view') ?? 'local';
  if (view !== 'owner' && view !== 'local') return;
  const section = fields.get('section');
  const member = fields.get('member');
  if (member !== null && (section !== 'members' || !vkId(member))) return;
  if (section === 'list' || section === 'mine')
    return fields.has('chat') || fields.has('generation') ? undefined : { view, section };
  const chatId = fields.get('chat');
  const raw = fields.get('generation') ?? '';
  const generation = Number(raw);
  if (!vkId(chatId) || !Number.isSafeInteger(generation) || !/^[1-9][0-9]*$/.test(raw) || !section)
    return;
  if (
    view === 'owner' &&
    (section === 'details' || section === 'budget' || section === 'diagnostics')
  )
    return { view, section, chatId, generation };
  if (
    !isEditor(section) &&
    section !== 'members' &&
    section !== 'conversation' &&
    section !== 'overview' &&
    section !== 'controls' &&
    section !== 'activity' &&
    section !== 'tokens'
  )
    return;
  const target = { chatId, generation, section, ...(member && { member }) };
  return view === 'owner' ? { ...target, section, view } : { ...target, section };
}
export function localHash(route?: Location) {
  if (!route) return '';
  const params = new URLSearchParams();
  if ('chatId' in route) {
    params.set('chat', route.chatId);
    params.set('generation', String(route.generation));
    if (route.section === 'members' && route.member) params.set('member', route.member);
  }
  params.set('section', route.section);
  if ('view' in route) params.set('view', route.view);
  return '#' + params.toString();
}
export function invalidLocalRoute(hash: string) {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  return (
    ['chat', 'generation', 'section', 'view', 'member'].some((k) => fields.has(k)) &&
    !localRoute(hash)
  );
}
