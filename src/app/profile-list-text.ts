import type { ProfileCommandList, ProfileCommandPartRange } from '../storage/profile-command-store';
import type { FactSourceKind, FactVisibility } from '../storage/participant-types';

const sourceLabels: Record<FactSourceKind, string> = {
  self: 'сам участник',
  admin: 'администратор',
  inferred: 'вывод бота',
};
const visibilityLabels: Record<FactVisibility, string> = {
  chat: 'видно в беседе',
  bot: 'скрыто от беседы',
  unknown: 'видимость не определена',
};
const fieldLabels = new Map([
  ['interest', 'Интерес'],
  ['city', 'Город'],
]);

export function profileListText(list: ProfileCommandList) {
  const safeTitle = (list.title ?? list.target.chatId).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  const title = [...safeTitle].slice(0, 160).join('') || list.target.chatId;
  const titleLine = `Профиль в «${title}» (${list.target.chatId})`;
  if (!list.facts.length)
    return [
      {
        first: 1,
        last: 1,
        fileCaption: titleLine,
        text: titleLine + '\nВ профиле пока нет доступных фактов.',
      },
    ];
  let text = titleLine;
  if (list.facts.some((fact) => fact.question === undefined))
    text +=
      '\nОтветьте на сообщение списка с командой /исправить N значение, /скрыть N или /отклонить N для фактов профиля.';
  if (list.facts.some((fact) => fact.question !== undefined))
    text += '\nОтветы анкеты можно исправить командой /анкета изменить в беседе.';
  const fileCaption = text + '\nВ файле — полный список.';
  for (const [index, fact] of list.facts.entries()) {
    const position = index + 1;
    const field = fact.question ?? fieldLabels.get(fact.fieldKey) ?? fact.fieldKey;
    const evidenceDate = new Date(fact.evidenceAt ?? NaN);
    const evidence = Number.isFinite(evidenceDate.getTime())
      ? ' · свидетельство от ' + evidenceDate.toISOString().slice(0, 10) + ' UTC'
      : '';
    const age = fact.stale ? ' · устарело' : '';
    const visibility = visibilityLabels[fact.visibility];
    const line = `\n${position}. ${escapeProfileText(field)} · ${sourceLabels[fact.sourceKind]} · ${visibility}${evidence}${age}\n   ${escapeProfileText(fact.value)}`;
    text += line;
  }
  return [
    { text, fileCaption, first: 1, last: list.facts.length } satisfies ProfileCommandPartRange & {
      text: string;
      fileCaption: string;
    },
  ];
}

function escapeProfileText(text: string) {
  return JSON.stringify(text).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (char) => '\\u{' + char.codePointAt(0)!.toString(16) + '}',
  );
}
