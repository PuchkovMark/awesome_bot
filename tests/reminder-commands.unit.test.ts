import { expect, test } from 'vitest';
import type { IncomingMessage } from '../src/contracts/index';
import { incomingReminderCommand, parseReminderCommand } from '../src/core/reminders/commands';

const reply: IncomingMessage = {
  kind: 'message',
  chatId: 'vk:2000000041',
  userId: 'vk:41',
  authorName: 'Ира',
  isGroupChat: true,
  isAdmin: false,
  isBot: false,
  text: '/напомни мне через 20 минут взять билет',
  messageId: '2',
  replyToMessageId: '1',
  replyAuthorId: 'vk:42',
  isReplyToBot: false,
  replyAddress: 'other',
  isMentioned: true,
  timestamp: 0,
  attachments: [],
};

test('подтверждённый ответ участнику с единственным упоминанием создаёт личное напоминание', () => {
  expect(incomingReminderCommand({ ...reply, soleBotMention: true })).toEqual({
    kind: 'create',
    input: 'через 20 минут взять билет',
  });
});

test.each(['2', '#2'])('уточнение с номером %s выбирает своё напоминание', (number) => {
  const prefix = '/Уточни напоминание ' + number;
  expect(parseReminderCommand(prefix + ' завтра в 18:00', false)).toEqual({
    kind: 'clarify',
    id: 2,
    input: 'завтра в 18:00',
  });
  expect(parseReminderCommand(prefix, false)).toEqual({ kind: 'clarify', id: 2, input: '' });
});

test.each(['18:00', '27.11.2026 в 18:00', '27 ноября в 18:00', 'завтра в 18:00'])(
  'начало срока «%s» остаётся в уточнении без номера',
  (input) => {
    expect(parseReminderCommand('/Уточни напоминание ' + input, false)).toEqual({
      kind: 'clarify',
      input,
    });
  },
);

test.each([
  ['адресат ответа неизвестен', { replyAddress: 'unknown', soleBotMention: true }],
  ['имя набрано вручную', { text: 'Пенёк, ' + reply.text, isMentioned: false }],
  ['нет признака единственного упоминания', {}],
  ['единственное упоминание не подтверждено', { soleBotMention: false }],
  ['выбран ещё один адресат', { hasOtherAddress: true, soleBotMention: true }],
  ['запрошен список', { text: '/Мои напоминания', soleBotMention: true }],
  ['автор не подтверждён', { isBot: 'unknown', soleBotMention: true }],
  ['ответ пришёл из лички', { chatId: 'vk:41', isGroupChat: false, soleBotMention: true }],
] as const)('личное напоминание в ответе участнику недоступно, когда %s', (_reason, extra) => {
  expect(incomingReminderCommand({ ...reply, ...extra })).toBeUndefined();
});

test('команда и дословное поле инструмента одинаково оставляют предмет незаполненным', async () => {
  const { reminderFields } = await import('../src/app/reminders');
  const start = Date.now();
  for (const subject of ['об этом', 'про это', 'Об этом!', 'это']) {
    expect(reminderFields(subject + ' завтра', start, 'Europe/Moscow')).toMatchObject({
      draft: { date: 'завтра', needs: 'time' },
      text: '',
    });
    expect(
      reminderFields('завтра в 18:00', start, 'Europe/Moscow', undefined, subject),
    ).toMatchObject({ draft: { needs: 'text' }, text: '' });
  }
  const actual = 'об этом отчёте для встречи';
  expect(reminderFields(actual + ' завтра в 18:00', start, 'Europe/Moscow')).toMatchObject({
    text: actual,
    dueAt: expect.any(Number),
  });
  expect(
    reminderFields('завтра в 18:00', start, 'Europe/Moscow', undefined, 'об этом', 'group'),
  ).toMatchObject({ text: 'об этом', dueAt: expect.any(Number) });
});

test.each([
  'Напомни мне завтра в 18:00 о враче',
  'Мои напоминания',
  'Отмени напоминание 4',
  'Уточни напоминание #4 завтра',
  'Повтори подтверждение #4',
  'Проверь напоминание #4',
  'Создать ещё одно #4',
])('слеш отделяет команду от реплики «%s»', (text) => {
  expect(parseReminderCommand(text, false)).toBeUndefined();
  expect(parseReminderCommand('/' + text, false)).toBeDefined();
  expect(parseReminderCommand('\\' + text, false)).toBeUndefined();
});
