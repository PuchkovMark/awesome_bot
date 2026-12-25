import { expect, test } from 'vitest';
import type { IncomingMessage } from '../src/contracts/index';
import { pictureRequest } from '../src/app/questionnaire-picture';

function request(text: string, changes: Partial<IncomingMessage> = {}) {
  return pictureRequest({
    kind: 'message',
    chatId: 'vk:2000000001',
    userId: 'vk:41',
    authorName: 'Мира',
    isGroupChat: true,
    isAdmin: false,
    isBot: false,
    messageId: '55',
    isMentioned: false,
    isReplyToBot: false,
    timestamp: 1000,
    attachments: [{ kind: 'photo', reference: '41:8' }],
    text,
    ...changes,
  });
}

const reply = { isReplyToBot: true, replyAddress: 'bot', replyToMessageId: '54' } as const;

test('прямую просьбу с фотографией можно адресовать именем, упоминанием или ответом', () => {
  expect(request('Пенёк, прикрепи эту картинку к моей анкете!')).toBe(true);
  expect(request('пенек добавь в мою анкету')).toBe(true);
  expect(request('Прикрепи фото к анкете', { isMentioned: true, soleBotMention: true })).toBe(true);
  for (const text of [
    'Вот эту картину сохранить в анкету',
    'Добавь в мою анкету',
    'Эту фотографию, пожалуйста, прикрепи к моей анкете',
  ])
    expect(request(text, reply), text).toBe(true);
  expect(
    request(
      'Пенек. А можешь эту картинку к моей анкете закрепить, чтобы при просмотре картинка была видна?',
      { ...reply, attachments: [], replyHasPhoto: true },
    ),
  ).toBe(true);
  expect(request('Закрепи этот рисунок в моей анкете', { ...reply, attachments: [] })).toBe(true);
  expect(
    request('Фотографию эту, которую я отправил, сохранить в анкету мою', {
      ...reply,
      attachments: [],
    }),
  ).toBe(true);
  expect(request('Пенёк, поставь эту картинку в анкету', { attachments: [] })).toBe(true);
});

test('упоминание темы, отрицание, цитирование и просьба другому участнику не открывают выбор', () => {
  for (const text of [
    'Добавь в мою анкету',
    'Пенёк, не добавляй это фото в мою анкету',
    'Пенёк, не надо, прикрепи эту картинку к моей анкете',
    'Пенёк, как добавить картинку к анкете?',
    'Пенёк, можешь заменить фото в моей анкете?',
    'Пенёк, прикрепить фото к анкете?',
    'Пенёк, а можно прикрепить фото к анкете?',
    'Пенёк, он сказал «прикрепи картинку к моей анкете»',
    '«Пенёк, добавь картинку в анкету»',
    'Пенёк, добавь фото в анкету Маши',
    'Пенёк, сохрани чужую анкету',
    'Пенёк, покажи фото в моей анкете',
    'Пенёк, прикрепи картинку к анкете и удали ответы',
    '/анкета фото подтвердить 0123456789abcdef',
  ])
    expect(request(text), text).toBe(false);
  expect(request('Добавь в мою анкету', { ...reply, attachments: [] })).toBe(false);
  for (const changes of [
    { isGroupChat: false },
    { isBot: true },
    { hasForwarded: true },
    { hasOtherAddress: true },
    { unverifiedReplyToMessageId: '54' },
    { replyToMessageId: '54', replyAddress: 'other' },
    { replyToMessageId: '54', replyAddress: 'unknown' },
  ] as const)
    expect(request('Пенёк, прикрепи моё фото к анкете', changes)).toBe(false);
});
