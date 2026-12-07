import { extractReminderTime } from './time';
import { unquotedParts } from '../author-text';

const prefix = /^(?:[\s,.!?—:-]*(?:пенек|пожалуйста|можешь|можно|тогда)[\s,.!?—:-]+)*/u;
const set =
  /^(?:поставь|установи|добавь|создай|запланируй|сделай)\s+(?:(?:мне|личное|одно|разовое)\s+)*напоминание(?!\p{L})/u;
const request =
  /^(?:можешь|прошу|хочу попросить)(?:\s+тебя)?\s+(?:поставить|создать|установить|добавить)\s+(?:мне\s+)?напоминание(?!\p{L})/u;
const own = /^напомни(?:те)?\s+мне(?!\p{L})/u;
const recall =
  /^напомни(?:те)?(?:\s+мне)?\s*,?\s*(?:что\s+мы|о ч[её]м|кто|когда\s+мы|как\s+мы|чем\s+законч)/iu;
const all =
  /^напомни(?:те)?\s+(?:всем(?:\s+(?:здесь|тут|в (?:этой )?беседе))?|всей (?:этой )?беседе)(?!\p{L})/u;
const otherTarget =
  /(?:в (?:друг\p{L}*|соседн\p{L}*) (?:чат|бесед)|(?:вместо меня|для (?!меня)|лично для )|напоминание\s+(?:ему|ей|им)(?!\p{L}))/u;

export function reminderIntent(text: string): 'personal' | 'group' | 'list' | undefined {
  const parts = unquotedParts(text);
  for (const part of parts) {
    for (const sentence of part.split(/[.!?\n]+/u)) {
      let line = sentence.trim().replace(prefix, '').trim();
      if (/^(?:через|сегодня|завтра|послезавтра|в)\s/u.test(line)) {
        const time = extractReminderTime(line);
        if (time.schedule || time.date) line = time.content.trim().replace(prefix, '').trim();
      }
      if (recall.test(line) || otherTarget.test(part)) continue;
      if (all.test(line)) {
        if (
          /^напомни(?:те)?\s+всем\s+(?:из\s|в\s+(?:чате|беседе)\s+(?!через|завтра|сегодня|про\s|о\s|в\s)|кроме\s)/u.test(
            line,
          )
        )
          return;
        return 'group';
      }
      const command = set.exec(line);
      if (command) {
        const rest = line.slice(command[0].length).trim();
        if (/^(?:всем|всей беседе)(?!\p{L})/u.test(rest)) return 'group';
        if (
          /^(?:ему|ей|им)(?!\p{L})/u.test(rest) ||
          /^\p{L}+[ую]\s+(?:через|завтра|сегодня|в \d)/u.test(rest)
        )
          return;
      }
      if (
        set.test(line) ||
        own.test(line) ||
        request.test(sentence.trim().replace(/^пенек[,!:\s]+/u, ''))
      )
        return 'personal';
      if (
        /^(?:(?:покажи|перечисли|назови)\s+(?:мне\s+)?мои (?:активные )?напоминания|(?:что|какие (?:напоминания|дела)) у меня(?: (?:сейчас |уже |на сегодня )?(?:запланировано|назначено|стоит|есть))?|какие у меня (?:сейчас )?напоминания|что (?:ты )?мне напомнишь)[\s,]*$/u.test(
          line,
        )
      )
        return 'list';
    }
  }
}

export function reminderTaskText(source: string, text: string) {
  const trimmed = text.trim();
  const normalized = trimmed.normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё', 'е');
  return unquotedParts(source).some((part) => part.includes(normalized)) ? trimmed : undefined;
}

export function asksForRecall(text: string) {
  return recall.test(text);
}

export function reminderTimeSource(source: string) {
  return unquotedParts(source).join(' ');
}

export function foreignReminderList(text: string) {
  return unquotedParts(text).some((part) => {
    const request = part.trim().replace(prefix, '');
    return (
      /^(?:какие|что|покажи|назови|есть ли)\s/u.test(request) &&
      /(?:напоминани|запланировано|назначено)/u.test(request) &&
      /(?:(?<!\p{L})у\s+(?!(?:меня|нас|команды|беседы|группы)(?:\s|[?!.]|$))\p{L}+|(?:его|ее|чужие|их)\s+напоминани)/u.test(
        request,
      )
    );
  });
}

const groupAudience =
  /^(?:всем(?:\s+(?:здесь|тут|в (?:этой|нашей) (?:беседе|группе)|в этом чате))?|всей (?:этой )?беседе)(?!\p{L})[\s,.:—-]*/iu;
function withoutTopicPrefix(text: string) {
  return text
    .trim()
    .replace(/^(?:про|о|об)\s+/iu, '')
    .trim();
}

/** Обычная адресная просьба позволяет взять дословную тему без повторения её в аргументах модели. */
export function explicitReminderContent(source: string, intent: 'personal' | 'group' | 'list') {
  if (intent === 'list') return;
  const content = extractReminderTime(source)
    .content.trim()
    .replace(/^(?:пен[её]к|пожалуйста)[\s,.:!—-]+/iu, '');
  if (intent === 'personal') {
    const stated =
      /^мне\s+(?:нужно|надо|необходимо)\s+([^.!?\n]+)[.!?]\s*(?:(?:пожалуйста|можешь)[, ]+)?(?:поставь|создай|установи|добавь)\s+(?:мне\s+)?напоминание[.!?]*$/iu.exec(
        content,
      );
    const direct = /^напомни(?:те)?\s+мне\s+([^.!?\n]+)[.!?]*$/iu.exec(content);
    const topic = stated?.[1] ?? direct?.[1];
    return topic && reminderTaskText(source, topic);
  }
  const verb = /^напомни(?:те)?\s+/iu.exec(content);
  if (!verb) return;
  const rest = content.slice(verb[0].length);
  if (!groupAudience.test(rest)) return;
  return reminderTaskText(source, withoutTopicPrefix(rest.replace(groupAudience, '')));
}
