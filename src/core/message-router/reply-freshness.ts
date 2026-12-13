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

export function classifyChange(question: Question, row: Later): Change {
  const direct = row.parent === question.platformId;
  const same = question.author === row.author;
  const sibling = !!question.parent && question.parent === row.parent;
  if (
    change.test(row.text) &&
    (direct || sibling || (!row.parent && same && schedule.test(question.text)))
  )
    return 'correction';
  if (direct || sibling) return 'reply';
  if (!same && !row.parent && newInvitation(question.text, row.text)) return 'independent';
  return 'unclear';
}

export function correctionAnswer(text: string) {
  // Выводим только значение времени, никогда не вставляем произвольный текст собеседника.
  const time =
    /^(?:уже\s+)?(?:перенесли\s+на|теперь\s+в|перенос\s+на)\s+((?:[01]?\d|2[0-3])(?::[0-5]\d)?|час|два|три|четыре|пять|шесть|семь|восемь|девять|десять|одиннадцать|двенадцать)(?:\s+(утра|вечера|дня))?(?:[.,!]?\s*вопрос закрыт)?[.!]?$/iu.exec(
      text.trim(),
    );
  if (time) return 'Понял, теперь в ' + time[1] + (time[2] ? ' ' + time[2] : '') + '.';
  if (/^(?:уже )?(?:отбой|вопрос закрыт|встречу отменили)[.!]?$/iu.test(text.trim()))
    return 'Понял, вопрос закрыт.';
  return 'Уточни, пожалуйста, что в итоге решили?';
}
