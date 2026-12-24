import { expect, test } from 'vitest';
import { answer, fixture, mention, until } from './helpers/application-response-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { rememberFacts } from '../src/storage/memory-evidence';

test('причина выбора ноутбука доступна только в исходном разговоре лички', async () => {
  const f = await fixture({ maintainLease: true, modelContextTokens: 32768 });
  try {
    async function ask(text: string) {
      const before = f.sends.filter((s) => s.peer_id === 41).length;
      f.submit(text, 41, undefined, 41);
      await until(() => expect(f.sends.filter((s) => s.peer_id === 41)).toHaveLength(before + 1));
    }
    const first = 'Ноутбук Кедр отклонили из-за шума вентилятора.';
    await ask(first);
    const life = lifecycleBackend(f.storage);
    const dm = life.current('vk:41');
    life.transaction(dm, (db) => {
      const id = db
        .prepare("SELECT id FROM messages WHERE chat_id=? AND role='user' AND text=?")
        .pluck()
        .get(dm.chatId, first) as number;
      rememberFacts(
        db,
        dm,
        [{ text: 'Кедр слишком шумный', status: 'confirmed', sources: [{ id, role: 'author' }] }],
        new Set([id]),
      );
    });
    const question = 'Почему мы отклонили ноутбук Кедр?';
    f.complete.mockResolvedValueOnce({ ...answer, text: 'Из-за шума вентилятора.' });
    await ask(question);
    const latest = () => JSON.stringify(f.complete.mock.calls.at(-1)![0].messages);
    expect(latest()).toContain('Кедр слишком шумный');
    expect(latest()).toContain('remembered');
    await f.trace(f.submit(mention + ' ' + question, 42), 15000);
    expect(latest()).not.toMatch(/шумный|вентилятора/u);
    await ask('/новый-контекст Дача');
    await ask(question);
    expect(latest()).not.toMatch(/шумный|вентилятора/u);
  } finally {
    await f.close();
  }
}, 45000);

test('при заполненной личке причина решения вытесняет лишние старые реплики, последний вопрос остаётся', async () => {
  const f = await fixture({ modelContextTokens: 16000, maintainLease: true });
  try {
    f.submit('Начало', 41, undefined, 41);
    await until(() => expect(f.sends.some((row) => row.peer_id === 41)).toBe(true));
    const life = lifecycleBackend(f.storage);
    const scope = life.current('vk:41');
    const reason = 'Ноутбук отклонили из-за шума вентилятора.';
    for (let i = 0; i < 45; i++) {
      const text = i ? 'Читаю книгу. '.repeat(50) + i : reason;
      const { id } = await f.storage.messages.append(scope, {
        chatId: scope.chatId,
        messageId: 'prev' + i,
        role: 'user',
        userId: 'vk:41',
        authorName: 'Саша',
        isGroupChat: false,
        text,
        timestamp: f.start + i,
      });
      if (!i)
        life.transaction(scope, (db) =>
          rememberFacts(
            db,
            scope,
            [{ text, status: 'confirmed', sources: [{ id, role: 'author' }] }],
            new Set([id]),
          ),
        );
    }
    f.at(1000);
    const question = 'Почему отклонили ноутбук?';
    await f.trace(f.submit(question, 41, undefined, 41), 15000, 41);
    const last = JSON.parse(f.complete.mock.calls.at(-1)![0].messages.at(-1)!.text!);
    expect(last.current.text).toBe(question);
    expect(last.remembered[0].text).toBe(reason);
  } finally {
    await f.close();
  }
}, 30000);
