import { unquotedParts } from '../core/author-text';
import { isRecapRequest } from '../core/chat-summaries/recap-intent';

const help =
  /(?:какие|список|доступн\p{L}*)\s+(?:\p{L}+\s+){0,2}команд|(?:как|где|хочу|можно|помоги).{0,85}(?:профил|свои факт|обо мне|про меня|расход|команд\p{L}* бот)|(?:как|чем).{0,85}(?:пользоват|использова|запуст)\p{L}*.{0,20}(?:команд|напоминани|анкет)|\/помощь(?!\p{L})/iu;
const mixed =
  /(?:(?:^|\s)(?:также|а (?:затем|потом|ещ[её])|и(?: потом)?)\s+|[.!?]\s+)(?:ещ[её]\s+)?(?:сделай|обнови|запомни|отправь|напомни|напиши|удали|измени|продолжи)/iu;

// Разбор справки нужен только в личном разговоре.
export function privateCodeModeRoute(text: string): 'help' | 'profile' | 'usage' | undefined {
  const live = unquotedParts(text).join(' ');
  if (isRecapRequest(live) || mixed.test(live)) return;
  if (help.test(live)) {
    const usage = /расход/u.test(live);
    const profile = /профил|свои факт|обо мне|про меня/u.test(live);
    if (usage && !profile) return 'usage';
    if (profile && !usage) return 'profile';
    return 'help';
  }
}
