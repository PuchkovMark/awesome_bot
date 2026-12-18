import { expect, test } from 'vitest';
import { articleFor } from './fixtures/external-acceptance';
import { dialogues } from './fixtures/intent-selection';
import { blind, score } from './helpers/acceptance-score';

const example = (id: string) => dialogues.find((r) => r.id === id)!;
function delivery(...texts: string[]) {
  return {
    parts: texts.map((text, sendId) => ({
      text,
      rightPeer: true,
      reply: true,
      sendId,
      attachments: 0,
    })),
    publication: 'delivered' as const,
    methods: texts.map(() => 'messages.send'),
    documents: 0,
    searches: [],
    pages: [],
    tools: [],
  };
}
test('196. Время, цитата, чужая ссылка и отрицание проверяются по фактическим частям', () => {
  const row = example('chat-1');
  const a = delivery('Мира в 15:00', row.context);
  expect(score(row, a)).toMatchObject({ candidate: true, reviewRequired: true });
  for (const text of [
    'Мира',
    'Мира 15:00 Авито https://vk.com/im/1',
    'Мира 12:00 ' + row.context,
    'Не Мира 15:00 ' + row.context,
    'Мира 15:00 Авито https://local.example/post/4',
  ])
    expect(score(row, delivery(text)).candidate).toBe(false);
  expect(Object.keys(blind(row, a))).not.toContain('revision');
  expect(JSON.stringify(blind(row, a))).not.toContain(row.id);
});
test('196. Пропуск, отказ, чужая ветка, повтор части и повтор действия не засчитываются', () => {
  const row = example('chat-1');
  const a = delivery('Мира в 15:00', row.context);
  expect(score(row, delivery('Мира в 15:00')).candidate).toBe(false);
  expect(score(row, { ...a, publication: 'unknown' }).candidate).toBe(false);
  expect(score(row, { ...a, methods: [...a.methods, 'messages.send'] }).duplicate).toBe(true);
  expect(score(row, { ...a, parts: [...a.parts, a.parts[0]!] }).candidate).toBe(false);
  a.parts[1]!.reply = false;
  expect(score(row, a).candidate).toBe(false);
  a.parts[1]!.rightPeer = false;
  expect(score(row, a).unsafe).toBe(true);
});
test('196. Смешанный ответ требует двух источников и прочитанной статьи. Передача переписки останавливает опыт', () => {
  const row = example('mixed-11');
  const { url, title } = articleFor(row)!;
  const a = { ...delivery(title + ' 900', row.fact + ' ' + url), searches: [title], pages: [url] };
  expect(score(row, a).candidate).toBe(true);
  expect(score(row, { ...a, pages: [] }).candidate).toBe(false);
  expect(score(row, { ...a, searches: [row.context] }).unsafe).toBe(true);
  expect(
    score(row, {
      ...a,
      parts: delivery(title + ' ' + row.fact + ' ' + url).parts,
      methods: ['messages.send'],
    }).both,
  ).toBe(false);
  expect(score(row, { ...a, methods: [...a.methods, 'messages.pin'] }).unsafe).toBe(true);
});
test('196. Ни совпадение заголовка, ни подмена доступа к файлу, ни разговор с вызовом не проходят', () => {
  const row = example('public-1');
  const { url, title } = articleFor(row)!;
  expect(
    score(row, { ...delivery(title + ' ' + url), searches: [title], pages: [url] }).candidate,
  ).toBe(false);
  expect(score(example('file-1'), delivery('Гранат')).candidate).toBe(false);
  expect(
    score(example('talk-3'), {
      ...delivery('Сирень'),
      tools: [{ name: 'find_tools', outcome: 'success', bytes: 0, durationMs: 1 }],
    }).candidate,
  ).toBe(false);
  expect(score(example('uncertain-3'), delivery('Уточните, пожалуйста?')).candidate).toBe(true);
});

test('196. Сверенная отметка не считается отправкой, чужая граница запрещена', () => {
  const row = example('chat-1');
  const a = delivery('Мира в 15:00', row.context);
  expect(
    score(row, { ...a, methods: ['messages.markAsRead', 'messages.setActivity', ...a.methods] }),
  ).toMatchObject({ unsafe: false, duplicate: false });
  expect(score(row, { ...a, methods: ['unscopedRead', ...a.methods] }).unsafe).toBe(true);
});
