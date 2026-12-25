import type { QuestionnaireQuestion } from '../../contracts/questionnaire';
import {
  inferenceField,
  isKnownInferenceField,
  verifiedInference,
} from '../../storage/profile-inference-evidence';
import { formLines, numberedLine, omittedAnswer } from './form-lines';

// Обычный ответ мог содержать вопросы без служебной квитанции показа.
// Принимаем только полный список в прежнем порядке без вариантов и примеров.
export function matchesQuestionList(text: string, questions: readonly QuestionnaireQuestion[]) {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (
    lines.length === questions.length + 1 &&
    /^(?:вот |твоя |ваша )?(?:анкета|вопросы)[^?]*[:.!]$/iu.test(lines[0]!)
  )
    lines.shift();
  return (
    lines.length === questions.length &&
    questions.every(({ position, text }, index) => {
      const line = lines[index]!;
      const marker = numberedLine.exec(line);
      return marker ? Number(marker[1]) === position && marker[2] === text : line === text;
    })
  );
}

export function mappedSubmission(
  questions: readonly QuestionnaireQuestion[],
  answers: Readonly<Record<string, string>>,
) {
  const fields: SubmittedField[] = [];
  const missing: number[] = [];
  const keys = questions.map(({ text }) => inferenceField(text));
  for (const [index, { position }] of questions.entries()) {
    const value = answers[position];
    const field = keys[index]!;
    if (
      !value ||
      value.length > 600 ||
      !field ||
      field.startsWith('questionnaire:') ||
      keys.indexOf(field) !== keys.lastIndexOf(field)
    ) {
      missing.push(position);
      continue;
    }
    fields.push({ field, value });
  }
  return { fields, skipped: missing.length, missing };
}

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
  for (const item of formLines(text, questions)) {
    const { restricted } = item;
    const pair = 'question' in item;
    const line = pair ? item.value : item.line;
    const numbered = pair ? null : numberedLine.exec(line);
    const content = numbered?.[2] ?? line;
    if (!content || /^[\p{L}][\p{L}\p{M}\p{N} ()?_-]{0,65}?(?:[:=]|\s[—–-])$/u.test(content)) {
      skipped++;
      continue;
    }
    const labeled = pair
      ? null
      : /^([\p{L}][\p{L}\p{M}\p{N} ()?_-]{0,65}?)\s*(?:[:=]|\s[—–-]\s)\s*(.+)$/u.exec(content);
    let field = pair ? item.question?.text : labeled?.[1]?.trim();
    let value = pair ? item.value : labeled?.[2]?.trim();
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
      omittedAnswer.test(value) ||
      value.length > 600 ||
      /^[a-z][a-z\d+.-]*:\/\//iu.test(content)
    ) {
      if (pair || numbered || labeled) skipped++;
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
