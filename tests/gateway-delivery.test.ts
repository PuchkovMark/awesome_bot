import { expect, test, vi } from 'vitest';
import { VkApiError } from '../src/channels/vk/api';
import { ownerFixture } from './helpers/owner-vk-fixture';

function loseFirstAttempt(f: Awaited<ReturnType<typeof ownerFixture>>) {
  const ordinary = f.request.getMockImplementation()!;
  let lost = false;
  f.request.mockImplementation(async (method, args) => {
    if (!lost && method === 'messages.send') {
      lost = true;
      throw Error('synthetic-loss');
    }
    return ordinary(method, args);
  });
  return () =>
    f.request.mock.calls
      .filter(([method]) => method === 'messages.send')
      .map(([, args]) => args.random_id);
}

test('Шлюз восстанавливает ответ Codex в работающем процессе без второго задания', async () => {
  const f = await ownerFixture();
  try {
    const attempts = loseFirstAttempt(f);
    const { m } = await f.send('Кодекс, тест');
    expect(f.sent.map((row) => row.text)).toEqual(['[Codex · Кабинет] Ответ по задаче ' + m.cmid]);
    expect(attempts()).toEqual([expect.any(Number), attempts()[0]]);
    await f.router.route(m);
    await f.send('Пенёк, другое сообщение');
    f.router.resume();
    await f.drain();
    expect(f.sent).toHaveLength(1);
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.store.owner.get(m.cmid)?.step).toBe('done');
  } finally {
    await f.close();
  }
});

test('Шлюз восстанавливает первое предложение без скачивания вложения и повторных публикаций', async () => {
  const f = await ownerFixture();
  try {
    f.ready.harness = false;
    const attempts = loseFirstAttempt(f);
    const { m } = await f.send('контроль недоступности', undefined, 273);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]?.text).toContain('Взять задачу?');
    expect(attempts()).toEqual([expect.any(Number), attempts()[0]]);
    await f.router.route(m);
    f.router.resume();
    await f.drain();
    expect(f.sent).toHaveLength(1);
    expect(f.store.owner.get(m.cmid)?.step).toBe('offer');
    expect(f.download).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.store.next()).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('Непринятая VK отправка сверяется таймером, просроченная или отозванная не возобновляется', async () => {
  const f = await ownerFixture();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    f.ready.harness = false;
    const normal = f.request.getMockImplementation()!;
    for (const mode of ['resume', 'expiry', 'detach']) {
      let first = true;
      f.request.mockImplementation(async (method, args) => {
        if (method === 'messages.send' && first) {
          first = false;
          throw new VkApiError(6);
        }
        return normal(method, args);
      });
      const before = f.sent.length;
      const { m } = await f.send('Приватная заявка', undefined, 34);
      expect(f.sent.length).toBe(before);
      if (mode === 'expiry') vi.setSystemTime(f.store.owner.get(m.cmid)!.expires);
      if (mode === 'detach') f.store.detach();
      await vi.advanceTimersByTimeAsync(4000);
      await f.drain();
      expect(f.sent.length).toBe(before + Number(mode === 'resume'));
      if (mode === 'resume') {
        const sendIds = f.request.mock.calls
          .filter(([method]) => method === 'messages.send')
          .map(([, a]) => a.random_id);
        expect(sendIds).toEqual([expect.any(Number), sendIds[0]]);
        await f.send('Нет', f.sent[0]);
      }
      expect(f.download).not.toHaveBeenCalled();
      expect(f.submit).not.toHaveBeenCalled();
    }
  } finally {
    vi.useRealTimers();
    await f.close();
  }
});

test('После потери квитанции достаточно сверить часть. Другое задание не начинается', async () => {
  const f = await ownerFixture();
  try {
    f.loseReceipt();
    const { m } = await f.send('Кодекс, проверка');
    await f.router.route(m);
    f.router.resume();
    await f.drain();
    expect(f.sent).toHaveLength(1);
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.request.mock.calls.filter(([method]) => method === 'messages.send')).toHaveLength(1);
    expect(f.store.owner.author(f.epoch, f.sent[0]!.conversation_message_id)).toMatchObject({
      role: 'codex',
      thread: 'new-' + m.cmid,
    });
  } finally {
    await f.close();
  }
});

test('Отсутствие части в короткой истории за пределами окна даёт одно предупреждение', async () => {
  const f = await ownerFixture();
  try {
    const normal = f.request.getMockImplementation()!;
    let skip = true;
    f.request.mockImplementation(async (method, args) => {
      if (method === 'messages.send' && skip) {
        skip = false;
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15_000);
        throw Error('lost');
      }
      return normal(method, args);
    });
    f.ready.harness = false;
    const { m } = await f.send('Без передачи помощнику', undefined, 40);
    await f.router.route(m);
    f.router.resume();
    await f.drain();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]?.text).toContain('Не удалось подтвердить доставку вопроса');
    expect(f.request.mock.calls.filter(([method]) => method === 'messages.send')).toHaveLength(2);
    expect(f.download).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});

test('При обрыве длинного результата видны первая часть и предупреждение о доставке без повторной команды', async () => {
  const f = await ownerFixture();
  const normal = f.request.getMockImplementation()!;
  try {
    f.submit.mockResolvedValueOnce({
      kind: 'reply',
      thread: 'long',
      title: 'Длинный',
      text: 'Содержание. '.repeat(740),
    });
    f.request.mockImplementation(async (method, args) => {
      if (
        method === 'messages.send' &&
        String(args.message).startsWith('[Codex') &&
        f.sent.length > 0
      )
        throw Error('dropped_part');
      return normal(method, args);
    });
    const { m } = await f.send('Кодекс, ответь');
    f.router.resume();
    await f.router.route(m);
    await f.drain();
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.sent).toHaveLength(2);
    expect(f.sent[0]!.text).toMatch(/^\[Codex · Длинный\]/u);
    expect(f.sent[1]!.text).toContain(
      'Ответ Codex получен. Не удалось подтвердить доставку всех частей',
    );
    expect(f.store.owner.parts(f.epoch, 'result:' + m.cmid).map((p) => !!p.received)).toEqual([
      true,
      false,
    ]);
  } finally {
    await f.close();
  }
});

test('Повтор ответа OpenClaw сначала находит квитанцию по прежнему ключу', async () => {
  const f = await ownerFixture();
  try {
    await f.send('Отчёт');
    const row = f.store.next()!;
    expect(f.store.issued(row)).toBe(true);
    expect(f.store.publishing(row, 1)).toBe(true);
    const reply = { text: 'Готово', files: [] };
    f.loseReceipt();
    await expect(f.messages.publish(row, reply, f.store, f.guard)).rejects.toThrow('lost_receipt');
    expect(await f.messages.publish(row, reply, f.store, f.guard)).toBe(true);
    expect(f.sent).toHaveLength(1);
    expect(f.store.part(row.cmid, 0).received).toBe(f.sent[0]!.conversation_message_id);
  } finally {
    await f.close();
  }
});
