import { unquotedParts } from '../core/author-text';
import { isRecapRequest } from '../core/chat-summaries/recap-intent';

const help =
  /(?:какие|список|доступн\p{L}*)\s+(?:\p{L}+\s+){0,2}команд|(?:как|где|хочу|можно|помоги).{0,85}(?:профил|свои факт|обо мне|про меня|расход|команд\p{L}* бот)|(?:как|чем).{0,85}(?:пользоват|использова|запуст)\p{L}*.{0,20}(?:команд|напоминани|анкет)|\/помощь(?!\p{L})/iu;
const reading =
  /кто такой|кто такая|почему.{0,70}(?:игнор\p{L}*|не отвеча\p{L}*).{0,64}[\p{L}]|(?:кто|что|когда).{0,70}(?:писал|написал|спрашивал)\p{L}*|(?:найди|поищи|отыщи|покажи).{0,70}(?:истори|переписк|сообщени|реплик|ветк)/iu;
const mixed =
  /(?:(?:^|\s)(?:также|а (?:затем|потом|ещ[её])|и(?: потом)?)\s+|[.!?]\s+)(?:ещ[её]\s+)?(?:сделай|обнови|запомни|отправь|напомни|напиши|удали|измени|продолжи)/iu;

export function codeModeRoute(
  text: string,
  group: boolean,
): 'help' | 'profile' | 'usage' | 'read' | undefined {
  const live = unquotedParts(text).join(' ');
  if (isRecapRequest(live) || mixed.test(live)) return;
  if (help.test(live)) {
    const usage = /расход/u.test(live);
    const profile = /профил|свои факт|обо мне|про меня/u.test(live);
    if (usage && !profile) return 'usage';
    if (profile && !usage) return 'profile';
    return 'help';
  }
  if (group && reading.test(live)) return 'read';
}
