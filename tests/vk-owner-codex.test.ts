import { expect, test, vi } from 'vitest';
import { ownerFixture } from './helpers/owner-vk-fixture';
import type { CodexResponse } from '../src/contracts/codex-bridge';

test('ответ на вопрос возвращается в тот же диалог, обычное сообщение снова предназначено OpenClaw', async () => {
  const f = await ownerFixture();
  try {
    for (const thread of ['A', 'B']) {
      const note = {
        id: thread,
        thread,
        title: 'Задача ' + thread,
        text: 'Продолжать?',
        question: 'ask-' + thread,
      };
      expect(await f.router.notify(f.epoch, note)).toBe(true);
      expect(await f.router.notify(f.epoch, note)).toBe(true);
    }
    expect(f.sent).toHaveLength(2);
    const [a, b] = f.sent;
    await f.send('Продолжай', b);
    await f.send('Продолжай', a);
    expect(f.submit.mock.calls.map(([r]) => [r.thread, r.question, r.text])).toEqual([
      ['B', 'ask-B', 'Продолжай'],
      ['A', 'ask-A', 'Продолжай'],
    ]);
    await f.send('Codex, продолжай', f.sent.at(-1));
    expect(f.submit.mock.calls.at(-1)?.[0]).toMatchObject({ thread: 'A' });
    expect(f.submit.mock.calls.at(-1)?.[0].question).toBeUndefined();
    const { m } = await f.send('Что думаешь о работе Codex?');
    expect(f.store.next()?.cmid).toBe(m.cmid);
    f.store.detach();
    expect(
      await f.router.notify(f.epoch, { id: '3', thread: 'C', title: 'В', text: 'Старый вопрос' }),
    ).toBe(false);
    expect(f.store.owner.author(f.epoch, a!.conversation_message_id)).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('выбор проекта предшествует загрузке. Новая задача, продолжение, закрытый вопрос и устаревший выбор', async () => {
  const f = await ownerFixture();
  try {
    f.projects.push('Лента');
    const { m } = await f.send('Кодекс, проверь', undefined, 99);
    const prompt = f.sent[0]!;
    expect(prompt.text).toContain('2. Лента');
    expect(f.download).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    await f.send('2', prompt);
    await f.send('2', prompt);
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.submit.mock.calls[0]?.[0]).toMatchObject({
      project: 'Лента',
      community: 314,
      peer: 73,
      cmid: m.cmid,
      epoch: f.epoch,
    });
    expect(f.submit.mock.calls[0]?.[0].thread).toBeUndefined();
    expect(f.sent.at(-1)?.text).toMatch(/^\[Codex · Кабинет\]/u);
    f.submit.mockResolvedValueOnce({ kind: 'closed' });
    await f.send('ещё раз', f.sent.at(-1));
    expect(f.submit.mock.calls.at(-1)?.[0].thread).toBe('new-' + m.cmid);
    expect(f.submit.mock.calls.at(-1)?.[0].project).toBeUndefined();
    expect(f.sent.at(-1)?.text).toContain('уже закрыт');
    await f.send('Codex, новый запрос');
    f.projects.reverse();
    await f.send('2', f.sent.at(-1));
    expect(f.sent.at(-1)?.text).toContain('Не удалось проверить');
    expect(f.submit).toHaveBeenCalledTimes(2);
  } finally {
    await f.close();
  }
});

test('потеря связи после выдачи не запускает вторую задачу и не блокирует чужой диалог', async () => {
  const f = await ownerFixture();
  const wait = Promise.withResolvers<CodexResponse>();
  f.submit.mockReturnValueOnce(wait.promise);
  try {
    const m = f.incoming('Кодекс, задача');
    await f.router.route(m);
    await vi.waitFor(() => expect(f.submit).toHaveBeenCalledTimes(1));
    expect(f.store.owner.get(m.cmid)?.step).toBe('issued');
    const penek = f.incoming('Пенёк, проверь');
    expect((await f.router.route(penek))?.cmid).toBe(penek.cmid);
    const personal = f.incoming('планы');
    await f.router.route(personal);
    expect(f.store.next()?.cmid).toBe(personal.cmid);
    const another = f.incoming('Кодекс, другая задача');
    await f.router.route(another);
    await vi.waitFor(() => expect(f.sent[0]?.text).toContain('Ответ по задаче ' + another.cmid));
    wait.resolve({ kind: 'unconfirmed' });
    await f.drain();
    await f.router.route(m);
    f.router.resume();
    await f.drain();
    expect(f.submit).toHaveBeenCalledTimes(2);
    expect(f.sent.at(-1)?.text).toContain('Не удалось подтвердить результат');
    expect(f.sent.at(-1)?.text).not.toContain('Взять задачу?');
  } finally {
    wait.resolve({ kind: 'unconfirmed' });
    await f.close();
  }
});

test('Ответ на структурированный вопрос Codex проходит, пока предыдущий ход ждёт этого ответа', async () => {
  const f = await ownerFixture();
  const hold = Promise.withResolvers<CodexResponse>();
  try {
    await f.router.notify(f.epoch, {
      id: 'origin',
      thread: 'A',
      title: 'Тест',
      text: 'Выбран диалог',
    });
    f.submit.mockImplementationOnce(() => hold.promise);
    await f.router.route(f.incoming('Запусти проверку', f.sent[0]));
    await vi.waitFor(() => expect(f.submit).toHaveBeenCalledTimes(1));
    await f.router.notify(f.epoch, {
      id: 'question',
      thread: 'A',
      title: 'Тест',
      text: 'Продолжить?',
      question: 'q1',
    });
    await f.router.route(f.incoming('Продолжай', f.sent.at(-1)));
    await vi.waitFor(() => expect(f.submit).toHaveBeenCalledTimes(2));
    expect(f.submit.mock.calls[1]?.[0]).toMatchObject({ thread: 'A', question: 'q1' });
  } finally {
    hold.resolve({ kind: 'reply', thread: 'A', text: 'Готово', title: 'Тест' });
    await f.close();
  }
});
