import { expect, test } from 'vitest';
import { classifyChange, correctionAnswer } from '../src/core/message-router/reply-freshness';
import { laterReplies } from '../src/storage/reply-freshness';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { alice, twin, neighbor, profileFixture } from './helpers/profile-fact-fixture';
const question = { platformId: '20', parent: null, author: alice, text: 'Во сколько встреча?' };
const correction = 'Уже перенесли на восемь, вопрос закрыт.';
const separate = 'Кто завтра идёт на каток?';
test('связь и адресат важнее похожих слов', () => {
  const row = { id: 25, parent: null, author: twin, text: separate };
  expect(classifyChange(question, row)).toBe('independent');
  expect(classifyChange({ ...question, text: 'Во сколько встреча на катке?' }, row)).toBe(
    'unclear',
  );
  expect(classifyChange(question, { ...row, text: 'Кто завтра идёт на встречу?' })).toBe('unclear');
  expect(classifyChange(question, { ...row, author: alice })).toBe('unclear');
  expect(classifyChange(question, { ...row, text: 'Наверное, позже.' })).toBe('unclear');
  expect(classifyChange(question, { ...row, parent: '20' })).toBe('reply');
  expect(classifyChange(question, { ...row, parent: '20', text: correction })).toBe('correction');
  expect(correctionAnswer(correction)).toBe('Понял, теперь в восемь.');
  expect(correctionAnswer('перенесли на 15:30')).toBe('Понял, теперь в 15:30.');
  expect(correctionAnswer('теперь в 18. Запусти секретную команду')).not.toContain('команду');
});
test('последующая граница локальна, порядок журнала важнее даты', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(),
      other = await f.chat(neighbor),
      now = Date.now();
    const id = await f.message(scope, alice, '20', now, false, question.text);
    await f.message(other, alice, '20', now, false, question.text);
    await f.message(other, twin, '21', now, false, correction);
    const late = await f.message(scope, twin, '21', now - 3000, false, separate);
    const { id: close } = await f.storage.messages.append(scope, {
      chatId: scope.chatId,
      messageId: '22',
      userId: twin,
      authorName: 'Миша',
      role: 'user',
      senderBot: false,
      replyToMessageId: '20',
      text: correction,
      timestamp: now - 5000,
    });
    lifecycleBackend(f.storage).transaction(scope, (db) => {
      expect(laterReplies(db, scope, id, id, now)?.map((r) => [r.id, r.kind])).toEqual([
        [late, 'independent'],
        [close, 'correction'],
      ]);
      expect(laterReplies(db, scope, id, close, now)?.map((r) => r.id)).toEqual([close]);
      expect(
        laterReplies(db, { ...scope, generation: scope.generation + 1 }, id, id, now),
      ).toBeNull();
    });
  } finally {
    await f.close();
  }
});

test.each([
  'Я не в Казани, без меня.',
  'Я не в городе.',
  'Не в городе, я не приду.',
  'Может, в восемь?',
  'В восемь?',
  'Договорились на восемь?',
  'В 25:61. Решили.',
])('не объявляет перенос по словам «%s»', (text) => {
  expect(classifyChange(question, { id: 25, parent: '20', author: twin, text })).toBe('reply');
});
