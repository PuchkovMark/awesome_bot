import { expect, test } from 'vitest';
import {
  choiceQuestion,
  ordinalChoice,
  withinChoiceWindow,
} from '../src/core/message-router/followup';
import { confirmChoice, openChoice } from '../src/storage/group-choices';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { scopeFor } from './helpers/connection-scope';
import { alice, twin, group, profileFixture } from './helpers/profile-fact-fixture';

const choice = 'У пруда или в сосновом бору?';
test('только выбор, без нового действия и второй темы', () => {
  expect(choiceQuestion(choice)).toBe(true);
  expect(choiceQuestion(choice + ' А потом?')).toBe(false);
  for (const text of [
    'ладно',
    'ладно, тогда второй, купи',
    'ладно, тогда второй?',
    'ладно, а кто второй',
    'да',
    'второй, купи',
    'первый?',
    'он сказал: тогда второй',
  ])
    expect(ordinalChoice(text)).toBe(false);
  for (const text of [
    'ладно, тогда второй',
    'Ладно, первую!',
    'тогда второй',
    'давай первую',
    '2',
    'Второй вариант!',
  ])
    expect(ordinalChoice(text)).toBe(true);
  for (const sec of [89, 90, 91])
    for (const n of [3, 4]) expect(withinChoiceWindow(sec * 1000, n)).toBe(sec <= 90 && n === 3);
});
test.each([
  'свой',
  'чужой',
  'нет квитанции',
  'два вопроса',
  'отзыв',
  'другая ветка',
  'закрыт',
  'выключение',
])('пара после перезапуска — %s', async (kind) => {
  const f = await profileFixture();
  try {
    let scope = await f.chat();
    const now = Date.now();
    const original = await f.message(scope, alice, '1', now);
    const use = () => lifecycleBackend(f.storage);
    const ask = async (id: string) => {
      const row = await f.storage.messages.append(scope, {
        chatId: group,
        userId: 'vk:-1',
        messageId: id,
        authorName: 'Пенёк',
        role: 'assistant',
        replyToMessageId: '1',
        text: choice,
        timestamp: now,
      });
      if (kind !== 'нет квитанции')
        use().transaction(scope, (db) => confirmChoice(db, scope, original, id, now));
      return row.id;
    };
    const q = await ask('2');
    if (kind === 'два вопроса') await ask('3');
    if (kind === 'закрыт') await f.message(scope, alice, '4', now);
    const current = await f.storage.messages.append(scope, {
      chatId: group,
      userId: kind === 'чужой' ? twin : alice,
      messageId: '5',
      authorName: 'Саша',
      role: 'user',
      senderBot: false,
      ...(kind === 'другая ветка' ? { replyToMessageId: '1' } : {}),
      text: 'тогда второй',
      timestamp: now + 1000,
    });
    await f.reopen();
    scope = scopeFor(f.storage, group);
    use().transaction(scope, (db) => {
      if (kind === 'отзыв')
        db.prepare(
          "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(?,?,?,'deleted')",
        ).run(q, group, scope.generation);
      if (kind === 'выключение')
        db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(group);
      expect(openChoice(db, scope, current.id, now + 90000)?.question).toBe(
        kind === 'свой' ? q : undefined,
      );
      expect(openChoice(db, scope, current.id, now + 91000)).toBeUndefined();
    });
  } finally {
    await f.close();
  }
});
