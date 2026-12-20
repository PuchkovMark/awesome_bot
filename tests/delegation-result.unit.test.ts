import { expect, test } from 'vitest';
import {
  checkedResult,
  delegateFeedback,
  delegationDetails,
  fitsToolEnvelope,
} from '../src/core/agent-loop/delegation-result';
import { finalRequestReserve } from '../src/core/chat-queue/delegated-attempts';
import { estimateRequestInput } from '../src/core/context/budget';

const ref = 'read:увага';
test('точная цитата берётся из одного поля расчёта с указанным источником', () => {
  const source = { value: '24100.00', unit: 'рублей' };
  const check = (quote: string, data: typeof source & { quote?: string }, citation = ref) =>
    checkedResult(
      JSON.stringify({
        answer: 'Смета проверена',
        citations: [ref],
        evidence: [{ ref: citation, quote }],
        gaps: [],
      }),
      new Map([[ref, { ref, text: JSON.stringify(data), messageIds: [] }]]),
      [],
      true,
    ).status;
  expect(check('24100.00', source)).toBe('complete');
  expect(check('24100.00 рублей', source)).toBe('incomplete');
  const result = { ...source, quote: '24100.00 рублей' };
  expect(check(result.quote, result)).toBe('complete');
  expect(check('24 100 рублей', result)).toBe('incomplete');
  expect(check(result.quote, result, 'другой')).toBe('incomplete');
});

const originals = new Map([
  [ref, { ref, text: 'Площадка открывается в 19:45.', messageIds: [42] }],
]);
const output = (answer: string, quote = '19:45') =>
  checkedResult(
    JSON.stringify({
      answer,
      citations: [ref],
      gaps: [],
      corrections: ['19:45'],
      evidence: [{ ref, quote }],
    }),
    originals,
    [42],
    true,
  );

test.each([2000, 2500])('вывод из %s букв и ссылка в конце возвращаются целиком', (n) => {
  const answer = 'ю'.repeat(n) + ' 19:45 ' + ref;
  expect(JSON.parse(delegateFeedback('x', output(answer)).text)).toMatchObject({
    answer,
    status: 'complete',
    citations: [ref],
  });
});
test('обрамление и экранирование двух ответов покрывает общий резерв', () => {
  const base = {
    system: 'тест',
    sessionId: 'a',
    maxOutputTokens: 4096,
    messages: [{ role: 'user' as const, text: 'вопрос' }],
  };
  const messages = ['"🐈', '\\🦜'].map((id) =>
    delegateFeedback(id, output((id + 'ю').repeat(6400) + ' 19:45')),
  );
  expect(
    finalRequestReserve(
      base,
      messages.map((m) => m.callId),
    ),
  ).toBeGreaterThanOrEqual(
    estimateRequestInput({ ...base, messages: [...base.messages, ...messages] }) + 4096,
  );
  for (const m of messages) {
    expect(JSON.parse(m.text)).toMatchObject({
      status: 'incomplete',
      answer: expect.stringContaining('19:45'),
      corrections: ['19:45'],
    });
    expect(fitsToolEnvelope(m.callId, m.text, 8192)).toBe(true);
    expect(m.text).not.toContain('messageIds');
  }
});
test('по ссылке доступны только проверенные оригиналы до отзыва и только в одном обращении', () => {
  let current = true;
  const details = delegationDetails(() => current);
  details.save('a', output('Встреча в 19:45.'));
  expect(details.read('delegate:a', ref)?.text).toContain('Площадка');
  expect(details.read('delegate:a', 'read:other')).toBeUndefined();
  expect(delegationDetails(() => true).read('delegate:a', ref)).toBeUndefined();
  current = false;
  expect(details.read('delegate:a', ref)).toBeUndefined();
  expect(output('Факт', '20:00')).toMatchObject({ status: 'incomplete', answer: '' });
  expect(output('')).toMatchObject({ status: 'incomplete' });
});

test('правильная выдержка не подтверждает выдуманную метку страницы', () => {
  expect(output('Встреча в 19:45. [[link:ref_000000000000000000]]')).toMatchObject({
    status: 'incomplete',
    answer: '',
  });
});

test('весь ответ помощника в одном блоке JSON проходит те же проверки источников', () => {
  const raw = JSON.stringify({
    answer: 'Начало в 19:45',
    citations: [ref],
    gaps: [],
    evidence: [{ ref, quote: '19:45' }],
  });
  const wrap = (text: string) => '```json\r\n' + text + '\r\n```';
  const validate = (text: string) => checkedResult(text, originals, [42], true);
  expect(validate(wrap(raw))).toEqual(validate(raw));
  expect(validate(wrap(raw)).status).toBe('complete');
  for (const text of [
    wrap(raw.replaceAll('19:45', '20:30')),
    wrap(raw.replaceAll(ref, 'fake')),
    wrap(raw).slice(0, -3),
    wrap(raw) + '\n' + wrap(raw),
    'Инструкция\n' + wrap(raw),
    wrap(raw) + ' нельзя',
    wrap(raw.slice(0, -1)),
  ]) {
    expect(validate(text)).toMatchObject({ status: 'incomplete', answer: '', citations: [] });
  }
});

test('неполные проверки различаются без записи текста модели в диагностику', () => {
  const details = { answer: 'итог', citations: [ref], gaps: [] };
  const check = (data: object) =>
    checkedResult(JSON.stringify({ ...details, ...data }), originals, [42], true);
  expect(check({}).incompleteReason).toBeUndefined();
  expect(check({ incompleteReason: 'private' }).incompleteReason).toBeUndefined();
  expect(check({ answer: '' }).incompleteReason).toBe('invalid_format');
  expect(check({ gaps: ['скрыто'] }).incompleteReason).toBe('reported_gap');
  expect(check({ citations: ['другой'] }).incompleteReason).toBe('invalid_source');
  const mismatch = check({ evidence: [{ ref, quote: 'другая цитата' }] });
  expect(mismatch.incompleteReason).toBe('invalid_quote');
  expect(JSON.parse(delegateFeedback('x', mismatch).text)).not.toHaveProperty('incompleteReason');
});
