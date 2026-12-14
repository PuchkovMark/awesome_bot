interface Question {
  text: string;
  author: string;
  platformId: string;
  parent: string | null;
}
interface Later {
  text: string;
  author: string;
  parent: string | null;
  id: number;
}
export type Change = 'independent' | 'unclear' | 'reply' | 'correction';

const change =
  /(?<!\p{L})(?:перен[её]с|перенос|отмен|уточнен|поправк|исправл|вопрос закрыт|отбой|изменил|теперь в |уже в |не в |ошиб|опечатк)/iu;
const schedule =
  /(?:во сколько|когда|врем[яе]|встреч|сбор|начал|начина|приход|договор|расписан|перен[её]с|перенос)/iu;

const confirmedTime =
  /^(?:договорились(?: окончательно)? на |в (?=[^.!?]+[.!]\s*решили)|нет,?\s+в (?:[0-9:]+|[а-яё]+) не встречаемся[.!]\s*)((?:[01]?\d|2[0-3])(?::[0-5]\d)?|час|два|три|четыре|пять|шесть|семь|восемь|девять|десять|одиннадцать|двенадцать)(?:\s+(утра|вечера|дня))?(?:[.!]\s*(?:всем уже написал[аи]?|решили)|\s+утвердили)?[.!]?$/iu;
function approved(text: string) {
  const match = confirmedTime.exec(text.trim());
  if (!match || (/^нет/iu.test(match[0]) && !/утвердили[.!]?$/iu.test(match[0]))) return;
  return match;
}

function newInvitation(question: string, text: string) {
  // Узкий локальный признак другой ветки. Участник собирает компанию
  // для отдельного занятия, исходная просьба касается времени.
  if (!schedule.test(question) || change.test(text)) return false;
  const destination =
    /^кто\s+(?:(?:сегодня|завтра|вечером|с нами|из вас)\s+)?(?:ид[её]т|пойд[её]т|едет|поедет|хочет)\s+(?:на|в)\s+([а-яё]{4,})\s*\?$/iu
      .exec(text.trim())?.[1]
      ?.toLowerCase();
  return (
    !!destination &&
    !/^(?:встреч|сбор|меропр|свидан|мест|эту|нашу|туда|тоже)/u.test(destination) &&
    !question.toLowerCase().includes(destination.slice(0, 3))
  );
}

const movedTime =
  /^(?:уже\s+)?(?:перенесли\s+на|теперь\s+в|перенос\s+на)\s+((?:[01]?\d|2[0-3])(?::[0-5]\d)?|час|два|три|четыре|пять|шесть|семь|восемь|девять|десять|одиннадцать|двенадцать)(?:\s+(утра|вечера|дня))?(?:[.,!]?\s*вопрос закрыт)?[.!]?$/iu;
const rescheduled =
  /^(?:(?:вс[её]|ок(?:ей)?|итак|хорошо)[,!]?\s+)?(?:окончательно\s+)?(?:в|на)\s+((?:[01]?\d|2[0-3]):[0-5]\d)(?:\s*[,!.]\s*|\s+)(?:согласовано со всеми|все согласны|всех предупредили|все подтвердили)[.!]?$/iu;

function personalOrUnchanged(text: string) {
  return (
    /^(?:я\s+не в \p{L}+|(?:я\s+)?не в \p{L}+[,.!]?\s*(?:без меня|я не приду))[.!]?$/iu.test(
      text,
    ) ||
    /^(?:нет[,!]?\s*)?(?:перенос отменяется|перенос отменили|не переносим)(?:[,.!]\s*оставляем (?:как было|[а-яё]+|[\d:]+))?[.!]?$/iu.test(
      text,
    ) ||
    /^(?:ошибка|опечатка) в (?:имени|фамилии)[,.!]\s*(?:со временем вс[её] верно|время верное)[.!]?$/iu.test(
      text,
    ) ||
    /^(?:а если|может|давайте|что если|как насч[её]т)(?!\p{L})/iu.test(text) ||
    text.endsWith('?')
  );
}

type Decision = { kind: Exclude<Change, 'correction'> } | { kind: 'correction'; answer: string };

export function assessChange(question: Question, row: Later): Decision {
  const direct = row.parent === question.platformId;
  const same = question.author === row.author;
  const sibling = !!question.parent && question.parent === row.parent;
  const text = row.text.trim();
  const timing = schedule.test(question.text);
  const linked = direct || sibling || (!row.parent && same && timing);
  if (linked && (!timing || !personalOrUnchanged(text))) {
    const time =
      timing && Array.from(question.text).length <= 2048 && Array.from(row.text).length <= 2048
        ? (rescheduled.exec(text) ?? approved(text) ?? movedTime.exec(text))
        : undefined;
    if (
      time &&
      (!time[2] || !/^\d/u.test(time[1]!) || /^(?:0?[1-9]|1[012])(?::|$)/u.test(time[1]!))
    )
      return { kind: 'correction', answer: timeAnswer(time) };
    if (
      change.test(text) &&
      (!timing ||
        /^(?:(?:да|нет|уже|вс[её]|ок(?:ей)?)[,!]?\s+)?(?:время|встреч|сбор|план|начал|мы |перен|отмен|отбой|правк|поправ|опечатк|исправ|ошиб|теперь|уже|не в |измен|уточн|вопрос закрыт)/iu.test(
          text,
        ))
    )
      return { kind: 'correction', answer: otherCorrection(text, timing) };
  }
  if (direct || sibling) return { kind: 'reply' };
  if (!same && !row.parent && newInvitation(question.text, text)) return { kind: 'independent' };
  return { kind: 'unclear' };
}

// В ответ попадают только проверенные части времени, без произвольного текста человека.
function timeAnswer(time: RegExpExecArray) {
  return 'Понял, теперь в ' + time[1]!.toLowerCase() + (time[2] ? ' ' + time[2] : '') + '.';
}
function otherCorrection(text: string, timing: boolean) {
  if (/^(?:уже )?(?:отбой|вопрос закрыт|встречу отменили)[.!]?$/iu.test(text))
    return 'Понял, вопрос закрыт.';
  if (timing && /(?:измен|перен|врем)/iu.test(text)) return 'Во сколько теперь встречаемся?';
  return 'Уточни, пожалуйста, что в итоге решили?';
}
