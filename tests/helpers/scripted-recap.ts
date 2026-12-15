/** Имитатор старых сценариев сжатия. Не используется приложением и не проверяет выбор модели. */
import type { SummaryPeriod } from '../../src/storage/chat-summary-store';
import { parseRecapPeriod } from '../../src/core/chat-summaries/recap-period';
import { unquotedParts } from '../../src/core/author-text';

const recapIntent =
  /(?:что (?:у нас |здесь |в чате )?(?:было(?! бы)|обсуждали|произошло)|перескажи|(?:сделай|дай) сводку|подведи итоги)(?!\p{L})/u;
const otherObject = /перескажи\s+(?:шутку|книгу|фильм|рассказ|сюжет|анекдот)(?!\p{L})/u;

export function discussesRecapCommand(text: string) {
  if (!/переска[жз]|сводк|выжимк|дайджест|итоги/iu.test(text)) return false;
  return unquotedParts(text).some((part) =>
    /(?:нужна|добавим|добавить|предлагаю|пример|формулировк[аи])\s+(?:новую?\s+)?команд/iu.test(
      part,
    ),
  );
}

export function isRecapRequest(text: string) {
  const parts = unquotedParts(text);
  return (
    parts.some((part) => recapIntent.test(part)) && !parts.some((part) => otherObject.test(part))
  );
}
export function recapPeriod(
  text: string,
  now: number,
  timezone: string,
): SummaryPeriod | 'clarify' | null {
  if (!isRecapRequest(text)) return null;
  const result = parseRecapPeriod(text, now, timezone);
  return result.kind === 'period' ? result.period : 'clarify';
}
