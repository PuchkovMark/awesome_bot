import { expect, test } from 'vitest';
import {
  extractReminderTime,
  reminderReplyValue,
  resolveReminderTime,
} from '../src/core/reminders/time';

function resolve(text: string, origin: string, timezone?: string) {
  return resolveReminderTime({
    ...extractReminderTime(text),
    originAt: Date.parse(origin),
    ...(timezone === undefined ? {} : { timezone }),
  });
}

test('относительный срок идёт от исходного сообщения, а в подтверждении доступен UTC', () => {
  const origin = '2026-11-23T19:00:00Z';
  const processedAt = Date.parse('2026-11-23T19:03:00Z');
  const time = resolve('через 20 минут взять документы', origin);
  expect(time).toEqual({
    kind: 'scheduled',
    dueAt: Date.parse('2026-11-23T19:20:00Z'),
    timezone: 'UTC',
  });
  if (time.kind === 'scheduled') expect(time.dueAt - processedAt).toBe(17 * 60_000);
});

test.each([
  ['завтра в 18:00 по Москве', '2026-11-23T20:55:00Z', '2026-11-24T15:00:00Z'],
  ['завтра в 00:00 Europe/Moscow', '2026-11-30T20:55:00Z', '2026-11-30T21:00:00Z'],
  ['1.1 в 18:00 Asia/Tokyo', '2026-01-01T00:00:00Z', '2026-01-01T09:00:00Z'],
])('дата %s рассчитывается по явному поясу', (text, origin, due) => {
  expect(resolve(text, origin, 'America/New_York')).toMatchObject({
    kind: 'scheduled',
    dueAt: Date.parse(due),
  });
});

test('без личной зоны и при разговорном времени требуется уточнение', () => {
  expect(resolve('завтра в 18:00', '2026-11-23T20:55:00Z')).toEqual({ kind: 'zone' });
  expect(resolve('завтра вечером взять документы', '2026-11-23T20:55:00Z', 'UTC')).toEqual({
    kind: 'time',
  });
  expect(extractReminderTime('завтра вечером взять документы')).toMatchObject({
    date: 'завтра',
    content: 'взять документы',
  });
});

test('весенний пропуск и осенний повтор часа требуют выбора', () => {
  expect(resolve('завтра в 02:30', '2026-03-28T20:55:00Z', 'Europe/Berlin')).toEqual({
    kind: 'skipped',
  });
  expect(resolve('завтра в 02:30', '2026-10-24T20:55:00Z', 'Europe/Berlin')).toEqual({
    kind: 'overlap',
    choices: [Date.parse('2026-10-25T00:30:00Z'), Date.parse('2026-10-25T01:30:00Z')],
    timezone: 'Europe/Berlin',
  });
});

test('день и часы могут стоять по разные стороны поручения', () => {
  for (const input of [
    'завтра забрать 2 посылки в 18:00 по Москве',
    'завтра в 18:00 по Москве забрать 2 посылки',
    'в 18:00 забрать 2 посылки завтра по Москве',
  ]) {
    expect(extractReminderTime(input).content).toBe('забрать 2 посылки');
    expect(resolve(input, '2026-11-25T12:00:00Z')).toMatchObject({
      kind: 'scheduled',
      dueAt: Date.UTC(2026, 10, 26, 15),
    });
  }
});

test('день с названием месяца проверяется как календарная дата', () => {
  const origin = '2026-11-25T12:00:00Z';
  for (const input of [
    '27 ноября в 18:00 по Москве забрать посылку',
    '27 ноября 2026 года 18:00 по Москве забрать посылку',
    'в 18:00 забрать посылку 27 ноября по Москве',
  ]) {
    expect(extractReminderTime(input).content).toBe('забрать посылку');
    expect(resolve(input, origin)).toEqual({
      kind: 'scheduled',
      dueAt: Date.UTC(2026, 10, 27, 15),
      timezone: 'Europe/Moscow',
    });
  }
  expect(extractReminderTime('27 ноября забрать посылку')).toMatchObject({
    date: '27.11',
    content: 'забрать посылку',
    schedule: undefined,
  });
  expect(resolve('31 ноября в 18:00 по Москве забрать посылку', origin)).toEqual({
    kind: 'time',
  });
});

test.each([
  ['UTC+3', '+03:00', Date.UTC(2026, 10, 26, 15)],
  ['UTC-3:30', '-03:30', Date.UTC(2026, 10, 26, 21, 30)],
])('смещение %s действует на конкретный срок', (zone, timezone, dueAt) => {
  const input = 'завтра в 18:00 ' + zone + ' забрать документы';
  expect(extractReminderTime(input).content).toBe('забрать документы');
  expect(resolve(input, '2026-11-25T12:00:00Z', 'Asia/Tokyo')).toEqual({
    kind: 'scheduled',
    dueAt,
    timezone,
  });
});

test('неверное смещение требует уточнения, а URL целиком остаётся поручением', () => {
  const origin = '2026-11-25T12:00:00Z';
  for (const zone of ['UTC+25', 'UTC+3:80', 'UTC+']) {
    const input = 'завтра в 18:00 ' + zone + ' забрать документы';
    expect(extractReminderTime(input).content).toBe('забрать документы');
    expect(resolve(input, origin, 'Europe/Moscow')).toEqual({ kind: 'zone' });
  }
  const content = 'отправить ссылку https://example.org/Europe/Moscow/27.11/?ref=UTC+3-';
  const input = 'через 20 минут ' + content;
  expect(extractReminderTime(input).content).toBe(content);
  expect(resolve(input, origin)).toEqual({
    kind: 'scheduled',
    dueAt: Date.UTC(2026, 10, 25, 12, 20),
    timezone: 'UTC',
  });
});

test('составная длительность и взаимоисключающие варианты', () => {
  expect(extractReminderTime('через 1 час 30 минут забрать 2 посылки')).toMatchObject({
    schedule: { kind: 'relative', minutes: 90 },
    content: 'забрать 2 посылки',
  });
  expect(extractReminderTime('через 1 час или через 2 часа забрать посылку')).toMatchObject({
    schedule: undefined,
    timeExample: 'через 2 часа',
    content: 'забрать посылку',
  });
  for (const input of [
    '1 час и ещё немного',
    '1 час и ещё несколько минут',
    '1 час, несколько минут',
    '1 час и ещё пару минут',
    '1 час с половиной',
    '1 час 2 секунды',
    '1 час или полчаса',
    '1 час или через 2',
    'час или через 2 часа',
    '1 час или через месяц',
    '1 час 2 месяца',
  ])
    expect(extractReminderTime('через ' + input + ' забрать посылку')).toMatchObject({
      schedule: undefined,
      ambiguous: true,
      content: 'забрать посылку',
    });
  expect(extractReminderTime('в 18:00 или 19:00 забрать посылку')).toMatchObject({
    schedule: undefined,
    ambiguous: true,
    content: 'забрать посылку',
  });
  expect(extractReminderTime('в 18:00 или вечером забрать посылку')).toMatchObject({
    schedule: undefined,
    ambiguous: true,
    content: 'забрать посылку',
  });
});

test.each(['1 час и 30', '1 час 30', '1 час, ещё 30', '1 час и 30 и 10 минут'])(
  'неполная длительность «%s» отделяется от поручения целиком',
  (duration) => {
    expect(extractReminderTime(`через ${duration} забрать посылку`)).toMatchObject({
      schedule: undefined,
      ambiguous: true,
      timeExample: 'через 1 час 30 минут',
      content: 'забрать посылку',
    });
  },
);

test.each([
  ['через 1 час 30 мин забрать билет', 90, 'забрать билет'],
  ['забрать через 1 час 30 мин. билет', 90, 'забрать билет'],
  ['через 1 час, 30 минут забрать посылку', 90, 'забрать посылку'],
  ['через 1 час забрать 30 посылок', 60, 'забрать 30 посылок'],
  ['через 1 час: 30 посылок забрать', 60, '30 посылок забрать'],
  ['через 1 час пронести посылку через 3 коридора', 60, 'пронести посылку через 3 коридора'],
])('расчёт срока и сохранение поручения для «%s»', (request, minutes, content) => {
  const origin = '2026-11-25T12:00:00Z';
  expect(extractReminderTime(request)).toMatchObject({
    schedule: { kind: 'relative', minutes },
    ambiguous: false,
    content,
  });
  expect(resolve(request, origin)).toEqual({
    kind: 'scheduled',
    dueAt: Date.parse(origin) + minutes * 60_000,
    timezone: 'UTC',
  });
});

test('отдельная числовая дата и перечисление через запятую сохраняют поручение', () => {
  for (const input of [
    '27.11.2026 забрать 2 посылки в 18:00 по Москве',
    '27.11.2026 в 18:00 по Москве забрать 2 посылки',
    'в 18:00 забрать 2 посылки 27.11.2026 по Москве',
  ]) {
    expect(extractReminderTime(input).content).toBe('забрать 2 посылки');
    expect(resolve(input, '2026-11-25T12:00:00Z')).toMatchObject({
      kind: 'scheduled',
      dueAt: Date.UTC(2026, 10, 27, 15),
    });
  }
  expect(extractReminderTime('через 1 час, 30 минут забрать 2 посылки')).toMatchObject({
    schedule: { kind: 'relative', minutes: 90 },
    content: 'забрать 2 посылки',
  });
  expect(extractReminderTime('через 1 час, ещё 30 минут обновить версию 3.14')).toMatchObject({
    schedule: { kind: 'relative', minutes: 90 },
    content: 'обновить версию 3.14',
  });
  expect(extractReminderTime('27.11.2026 проверить версию 2.10 в 18:00')).toMatchObject({
    schedule: { kind: 'local', date: '27.11.2026', hour: 18, minute: 0 },
    content: 'проверить версию 2.10',
  });
});

test('короткий ответ задаёт только время или пояс текущего напоминания', () => {
  expect(reminderReplyValue('Москва')).toEqual({ field: 'zone', input: 'Europe/Moscow' });
  expect(reminderReplyValue('UTC+3')).toEqual({ field: 'zone', input: 'UTC+3' });
  expect(reminderReplyValue('13:00')).toEqual({ field: 'time', input: 'в 13:00' });
  for (const reply of [
    'Как дела?',
    'Москва сегодня красивая',
    'В 13:00 забрать билет',
    'В 13:00 или в 17:00',
  ])
    expect(reminderReplyValue(reply)).toBeUndefined();
});

test('полный час словами с однозначной частью суток', () => {
  expect(reminderReplyValue('В шесть вечера.')).toEqual({ field: 'time', input: 'в 18:00' });
  expect(reminderReplyValue('в семь утра')).toEqual({ field: 'time', input: 'в 07:00' });
  expect(reminderReplyValue('в двенадцать дня')).toEqual({ field: 'time', input: 'в 12:00' });
  for (const line of ['в шесть', 'в двенадцать вечера', 'встреча в шесть вечера'])
    expect(reminderReplyValue(line)).toBeUndefined();
});
