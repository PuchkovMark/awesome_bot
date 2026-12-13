import { expect, test } from 'vitest';
import { receiptEffects, receiptMeasurement } from '../src/core/message-router/publication-receipt';

const text = 'Лавка и пруд';
const part = {
  messageId: '1',
  userId: 'vk:bot',
  authorName: '',
  timestamp: 0,
  text,
  replyToMessageId: '10',
} as const;
const base = {
  part,
  kind: 'answer',
  last: true,
  expectedReply: '10',
  text,
  topicText: '',
  previous: new Set<string>(),
  clarification: false,
  group: true,
  media: false,
  voice: false,
} as const;
test.each([
  {
    kind: 'notice',
    clarification: false,
    media: false,
    choice: false,
    assets: false,
    topic: false,
  },
  { kind: 'answer', clarification: true, media: true, choice: false, assets: false, topic: true },
  { kind: 'answer', clarification: false, media: true, choice: false, assets: true, topic: true },
  { kind: 'answer', clarification: false, media: false, choice: true, assets: false, topic: true },
] as const)('последствия квитанции $kind, уточнение $clarification, вложение $media', (row) => {
  const input = { ...base, ...row };
  const result = receiptEffects(input);
  expect(result).toMatchObject({
    choice: row.choice,
    assets: row.assets,
    completeTopic: row.topic,
    noticeValid: true,
  });
  expect(receiptEffects(input)).toEqual(result);
  expect(input.previous.size).toBe(0);
});
test('квитанция первой части, повтор и несовпадение полного текста', () => {
  const first = receiptEffects({ ...base, last: false, part: { ...part, text: 'Лавка ' } });
  expect(first).toMatchObject({ topicText: 'Лавка ', completeTopic: false, choice: false });
  const previous = new Set(['1']);
  const repeated = receiptEffects({
    ...base,
    previous,
    topicText: first.topicText,
    part: { ...part, text: 'Лавка ' },
  });
  expect(repeated).toMatchObject({ topicText: 'Лавка ', freshLast: false, choice: false });
  const end = {
    ...base,
    previous,
    topicText: repeated.topicText,
    part: { messageId: '2', userId: part.userId, authorName: '', timestamp: 1, text: 'и пруд' },
  };
  expect(receiptEffects(end)).toMatchObject({
    completeTopic: true,
    choice: false,
    replyValid: true,
    noticeValid: false,
  });
  expect(receiptEffects({ ...end, text: text + '!' }).completeTopic).toBe(false);
  expect(receiptEffects({ ...end, part: { ...end.part, replyToMessageId: '10' } }).replyValid).toBe(
    false,
  );
  expect(receiptEffects({ ...base, expectedReply: '11' }).replyValid).toBe(false);
  expect([...previous]).toEqual(['1']);
});
test('долговременное подтверждение и локальный повтор различаются', () => {
  expect(receiptMeasurement(true, true)).toBe('complete');
  expect(receiptMeasurement(true, false)).toBe('part');
  expect(receiptMeasurement(false, true)).toBe('skip');
  expect(receiptMeasurement(false, false)).toBe('skip');
});
