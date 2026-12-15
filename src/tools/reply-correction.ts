import { unquotedParts } from '../core/author-text';
const time = /(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])/gu;
const subject =
  /^(?:(?:объявление|подтверждаю|окончательно|уточнение)[.!:,\s]+)?((?:встреча|сбор|начало(?: встречи| мероприятия)?|лекция|тренировка|концерт|мероприятие|занятие)(?: [а-яё-]+){0,5}?) (?:состоится |будет |начнется )?(?:в |на |— )?((?:[01]?\d|2[0-3]):[0-5]\d)(?=[.!]|$)/u;

/** Проверяем ровно один фрагмент. Ссылки и произвольный текст от модели не принимаются. */
export function scheduleFact(text: string, announcement = false) {
  const plain = unquotedParts(text)[0]?.trim() ?? '';
  if (!plain || text.length > 1024 || text.match(time)?.length !== 1) return;
  const match = subject.exec(plain);
  if (!match || /(?:^|\s)(?:не|если|возможно|предположительно|либо|или)\s/u.test(plain)) return;
  if (announcement && !/^[.!\s]*$/u.test(plain.slice(match[0].length))) return;
  return { subject: match[1]!, time: match[2]! };
}

export function correctedTime(text: string, before: string, after: string, challenge: string) {
  const original = scheduleFact(text);
  const request = unquotedParts(challenge).join(' ').trim();
  if (
    !original ||
    original.time !== before ||
    before === after ||
    !/^([01]?\d|2[0-3]):[0-5]\d$/u.test(after) ||
    !/(?:^|\s)(?:ошиб|опечатк|исправ|поправ|неверн|перепут|не в )/u.test(request) ||
    /(?:^|\s)(?:не (?:исправ|меняй)|если|может|напиши|представь)/u.test(request) ||
    !request.match(time)?.includes(after) ||
    request.endsWith('?')
  )
    return;
  return { ...original, corrected: text.replace(before, after) };
}
