import type { QuestionnaireQuestion } from '../../contracts/questionnaire';
import {
  inferenceField,
  isKnownInferenceField,
  verifiedInference,
} from '../../storage/profile-inference-evidence';
import { unquotedLines } from '../author-text';

export interface SubmittedField {
  field: string;
  value: string;
  private?: true;
}

/** Each accepted field has a literal source in the participant's own submission. */
export function submittedFields(
  text: string,
  questions: readonly QuestionnaireQuestion[],
  proposed: readonly SubmittedField[],
) {
  const fields = new Map<string, SubmittedField>();
  let skipped = 0;
  // Подпись чужой анкеты или несколько анкет запрещают присвоить ответы отправителю.
  const ambiguous = (text.match(/^\s*(?:моя |мои )?анкет[аы]\s*[:.]?\s*$/gimu) ?? []).length > 1;
  const attributed =
    /(?:чужая анкета|анкета (?:моего |моей )?(?:друга|подруги|знакомого)|пересылаю (?:чужую |его |её )анкету|(?:анкета|анкету) (?:участника|участницы|от |для |@|\[id)|(?:его|е[её]|их) анкета)/iu;
  const namedForm = /^(?:[Вв]от )?[Аа]нкет[ау] (?!для себя|обо мне|от меня)[А-ЯЁ][а-яё]+(?:\s|$)/mu;
  if (ambiguous || attributed.test(text) || namedForm.test(text))
    return { fields: [], skipped: 1, ambiguous: true };
  for (const original of unquotedLines(text)) {
    const privateField = /[([]?только (?:для )?бот[ау][)\]]?/iu;
    const restricted = privateField.test(original) || /никому не показыва/iu.test(original);
    const line = original
      .replace(privateField, '')
      .replace(/[,;]?\s*никому не показыва\S*.*$/iu, '')
      .trim();
    if (!line || /^[>«“"]/u.test(line)) continue;
    const numbered = /^(\d{1,2})\s*[.)\-:]\s*(.*)$/u.exec(line);
    const content = numbered?.[2] ?? line;
    if (!content || /^[\p{L}][\p{L}\p{M}\p{N} ()?_-]{0,65}?(?:[:=]|\s[—–-])$/u.test(content)) {
      skipped++;
      continue;
    }
    const labeled = /^([\p{L}][\p{L}\p{M}\p{N} ()?_-]{0,65}?)\s*(?:[:=]|\s[—–-]\s)\s*(.+)$/u.exec(
      content,
    );
    let field = labeled?.[1]?.trim();
    let value = labeled?.[2]?.trim();
    if (!field && numbered) {
      field = questions.find((q) => q.position === Number(numbered[1]))?.text;
      value = content;
    }
    if (!field) {
      for (const candidate of proposed) {
        const verified = verifiedInference(line, candidate.field, candidate.value);
        if (verified) {
          field = verified.fieldKey;
          value = verified.value;
          break;
        }
      }
    }
    if (
      !field ||
      !value ||
      /^(?:[-—?]+|пропуск|пропускаю|не указано|неразборчиво)$/iu.test(value) ||
      value.length > 600 ||
      /^[a-z][a-z\d+.-]*:\/\//iu.test(content)
    ) {
      if (numbered || labeled) skipped++;
      continue;
    }
    // Двоеточие в поручении само по себе не создаёт поле профиля.
    if (
      labeled &&
      !numbered &&
      !isKnownInferenceField(field) &&
      !questions.some((q) => q.text === field) &&
      !proposed.some((candidate) => candidate.field === field && candidate.value === value)
    ) {
      skipped++;
      continue;
    }
    field = inferenceField(field);
    if (field.startsWith('questionnaire:') || !field) {
      skipped++;
      continue;
    }
    const key = field === 'interest' ? field + '\0' + value : field;
    const prior = fields.get(key);
    if (prior) {
      if (prior.value !== value) skipped++;
      if (restricted) prior.private = true;
    } else if (fields.size < 32) {
      fields.set(key, { field, value, ...(restricted && { private: true }) });
    } else skipped++;
  }
  return { fields: [...fields.values()], skipped };
}
