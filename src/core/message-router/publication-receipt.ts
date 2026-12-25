import type { PublishedPart } from '../../contracts/index';

interface ReceiptInput {
  readonly part: PublishedPart;
  readonly previous: ReadonlySet<string>;
  readonly last: boolean;
  readonly expectedReply: string | undefined;
  readonly text: string;
  readonly kind: 'answer' | 'notice';
  readonly clarification: boolean;
  readonly group: boolean;
  readonly media: boolean;
  readonly voice: boolean;
  readonly topicText: string | undefined;
}

// Применимость последствий к локальным частям. Доступ и повтор в БД проверяются в транзакции.
export function receiptEffects(input: ReceiptInput) {
  const {
    part,
    previous,
    last,
    expectedReply,
    kind,
    clarification,
    group,
    media,
    voice,
    topicText,
  } = input;
  const repeated = previous.has(part.messageId);
  const firstOrRepeat = repeated || previous.size === 0;
  const attached = part.replyToMessageId !== undefined;
  const sameTarget = part.replyToMessageId === expectedReply;
  const exact = part.text === input.text;
  const freshLast = last && !repeated;
  const answer = kind === 'answer';
  const visibleAnswer = answer && freshLast && !clarification;
  const accumulated =
    topicText !== undefined && answer && !repeated ? topicText + part.text : topicText;
  return {
    replyValid:
      group && previous.size === 0 ? sameTarget : !attached || (firstOrRepeat && sameTarget),
    noticeValid: attached && firstOrRepeat && sameTarget,
    web: answer && !clarification,
    choice:
      visibleAnswer &&
      group &&
      previous.size === 0 &&
      !!part.replyToMessageId &&
      exact &&
      !voice &&
      !media,
    assets: visibleAnswer && media,
    documentPrompt: last && exact,
    topicText: accumulated,
    completeTopic: answer && freshLast && accumulated === input.text,
    recap: answer && freshLast,
    knownRecap: answer && freshLast && exact && sameTarget,
    freshLast,
  };
}

// Квитанция может быть новой для текущей отправки и уже обработанной до перезапуска.
export function receiptMeasurement(newlyConfirmed: boolean, freshLast: boolean) {
  return newlyConfirmed ? (freshLast ? 'complete' : 'part') : 'skip';
}
