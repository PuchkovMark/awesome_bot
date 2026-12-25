import { unquotedOriginalParts } from '../author-text';
import { answerBody, omittedAnswer } from './form-lines';

export interface QuestionnaireCorrection {
  field: string;
  value?: string;
  supplement: boolean;
}

export function correctionValue(text: string) {
  const value = text.trim();
  if (
    value.length > 600 ||
    /[\r\n?？]|^(?:(?:отмена|не надо|нет|не меняй|не сохраняй)(?:[\s,.!]|$)|\/)/iu.test(value) ||
    unquotedOriginalParts(value).length !== 1 ||
    omittedAnswer.test(value) ||
    !value
  )
    return;
  return value;
}

// Модель выбирает действие. Слова поля и новое значение берём только из самой просьбы.
export function questionnaireCorrection(
  text: string,
  reply: boolean,
): QuestionnaireCorrection | undefined {
  const body = answerBody(text).replace(/[.!]$/u, '');
  if (
    /[\r\n?？]|(?:^|\s)(?:не|для|ему|ей|его|её|их|чужой|никогда|если|цитирую)(?=\s|$)/iu.test(
      body,
    ) ||
    unquotedOriginalParts(body).length !== 1
  )
    return;
  const action =
    /^(?:пожалуйста[ ,]+)?(?:измени|исправь|поменяй|замени|дополни|добавь|запиши|обнови|укажи)\s+(.+)$/iu.exec(
      body,
    );
  if (!action) return;
  const prefix = /^(?:[вк] (?:моей |мою |свою |своей )?анкет[еу]|у меня|мою анкету)[ ,:]+/iu;
  const field = action[1]!.replace(prefix, '').replace(/^(?:мой|мою|моё|мои) /iu, '');
  const match = /^(.*?)(?:\s+на\s+|\s*[:=–—]\s*|\s+-\s+)(.+)$/iu.exec(field);
  const key = (match?.[1] ?? field).replace(/\s+в (?:моей )?анкете$/iu, '').trim();
  if (!reply && !/(?:^|\s)анкет[еу](?:[\s,:]|$)/iu.test(body)) return;
  if (!key || key.length > 100 || /[^\p{L}\p{N} №-]/u.test(key)) return;
  const supplement = /(?:^|\s)(?:добавь|дополни|укажи|запиши)\s/iu.test(body);
  if (!match) return { field: key, supplement };
  const value = correctionValue(match[2]!);
  return value ? { field: key, supplement, value } : undefined;
}

export function correctionPosition(key: string) {
  const number = /^(?:ответ (?:на )?)?(?:(?:вопрос|пункт) )?№?\s*([1-9]\d?)$/iu.exec(key);
  return number ? Number(number[1]) : undefined;
}
