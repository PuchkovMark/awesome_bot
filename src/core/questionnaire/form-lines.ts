import type { QuestionnaireQuestion } from '../../contracts/questionnaire';
import { unquotedOriginalParts } from '../author-text';

export const numberedLine = /^(\d{1,2})\s*[.):\-–—]\s*(.*)$/u;
const answerLabel = /^(?:мой\s+)?ответ\s*(?:[:=]|[-–—])\s*/iu;
export const omittedAnswer = /^(?:[-–—?]+|пропуск|пропускаю|не указано|неразборчиво)$/iu;
const privateField = /[([]?только (?:для )?бот[ау][)\]]?/iu;
const hide = /[,;]?\s*никому не показыва\S*.*$/iu;

function clean(original: string) {
  return {
    line: original.replace(privateField, '').replace(hide, '').trim(),
    restricted: privateField.test(original) || hide.test(original),
  };
}

// В ответе на приглашение подпись может идти без скопированного вопроса.
export function directAnswer(text: string) {
  const trimmed = text.trim();
  if (!answerLabel.test(trimmed) || /[\r\n\u2028\u2029]/u.test(trimmed)) return text;
  const { line, restricted } = clean(trimmed);
  const value = line.replace(answerLabel, '');
  return restricted || omittedAnswer.test(value) ? '' : value;
}

function folded(text: string) {
  return text.toLowerCase().replaceAll('ё', 'е');
}

const submissionHeading =
  /^(?:(?:вот )?моя анкета|(?:сохрани|запиши|запомни) (?:мою анкету|мои ответы))[:.!]?[ \t]*\r?\n/iu;
export function ownSubmission(text: string) {
  return submissionHeading.test(answerBody(text));
}

export function answerBody(text: string) {
  return text
    .trim()
    .replace(/^(?:пен[её]к|\[(?:club|public)\d+\|[^\]\n]+\])(?:[ \t]*[,!:.])?\s+/iu, '');
}

// Пустая строка или цитата занимает своё место. Удалять её до сверки нельзя.
export function orderedAnswers(text: string, questions: readonly QuestionnaireQuestion[]) {
  if (questions.length < 2) return;
  const rows = answerBody(text)
    .replace(submissionHeading, '')
    .split(/\r\n?|[\n\u2028\u2029]/u);
  if (
    rows.length !== questions.length ||
    rows.some(
      (row) => numberedLine.test(row.trim()) || /^\p{L}[\p{L} ]{0,60}[:=]/u.test(row.trim()),
    )
  )
    return;
  return rows.map((row) => {
    const { line, restricted } = clean(row);
    return restricted || omittedAnswer.test(line) || unquotedOriginalParts(line).length !== 1
      ? ''
      : line;
  });
}

function startsWithQuestion(line: string, title: string) {
  if (!line.startsWith(title)) return false;
  const rest = line.slice(title.length);
  return !rest || /^\s*[:=–—-]/u.test(rest) || (/[?!.]$/u.test(title) && /^\s/u.test(rest));
}

type FormLine =
  | { line: string; restricted: boolean }
  | { question: QuestionnaireQuestion | null; value: string; restricted: boolean };

// Сначала отделяем целый вопрос. В самой подписи могут быть двоеточие, ссылка и ещё один вопрос.
export function formLines(text: string, questions: readonly QuestionnaireQuestion[]): FormLine[] {
  const lines = unquotedOriginalParts(text)
    .join('\0')
    .split(/\r\n?|[\n\u2028\u2029]/u);
  const result: FormLine[] = [];
  const headers = questions.map((question) => ({ question, title: folded(question.text) }));
  for (let i = 0; i < lines.length; i++) {
    const original = lines[i]!;
    if (original.includes('\0')) continue;
    const current = clean(original);
    const { line } = current;
    if (!line || /^[>«“"]/u.test(line)) continue;
    const number = numberedLine.exec(line);
    const body = number?.[2] ?? line;
    const key = folded(body);
    const matches = headers.filter(
      ({ title }) =>
        startsWithQuestion(key, title) ||
        (title.endsWith('?') && key.startsWith(title.slice(0, -1) + ':')),
    );
    let nextIndex = i + 1;
    while (nextIndex < lines.length && !lines[nextIndex]!.trim()) nextIndex++;
    const next = clean(lines[nextIndex] ?? '');
    const labeled = answerLabel.test(next.line);
    const byNumber = number && (answerLabel.test(body) || (!body && labeled));
    if (!matches.length && !byNumber) {
      // Номер из другой редакции не превращает незнакомый вопрос в ответ.
      if ((number && (labeled || body.endsWith('?'))) || answerLabel.test(line))
        result.push({ question: null, value: '', restricted: current.restricted });
      else result.push(current);
      continue;
    }
    const exact = matches.filter(({ title }) => key === title);
    const candidates = (byNumber ? headers : exact.length ? exact : matches).filter(
      ({ question }) => !number || question.position === Number(number[1]),
    );
    const question = candidates.length === 1 ? candidates[0]!.question : null;
    let value = byNumber
      ? body
      : question
        ? body
            .slice(
              question.text.endsWith('?') && !key.startsWith(folded(question.text))
                ? question.text.length - 1
                : question.text.length,
            )
            .trim()
            .replace(/^[:=–—-]\s*/u, '')
        : '';
    let restricted = current.restricted;
    if (!value && question && !lines[nextIndex]?.includes('\0')) {
      // После пустой строки нужна явная подпись. Цитату или следующий пункт не перескакиваем.
      const bare =
        nextIndex === i + 1 &&
        next.line &&
        !numberedLine.test(next.line) &&
        !/^[>«“"/]|[:=?]|\s[–—-]\s/u.test(next.line) &&
        !headers.some(({ title }) => startsWithQuestion(folded(next.line), title));
      if (labeled || bare) {
        value = next.line;
        restricted ||= next.restricted;
        i = nextIndex;
      }
    }
    value = value.replace(answerLabel, '').trim();
    if (
      headers.some(({ title }) => title === folded(value)) ||
      /^[>«“"]/u.test(value) ||
      omittedAnswer.test(value)
    )
      value = '';
    result.push({ question, value, restricted });
  }
  return result;
}
