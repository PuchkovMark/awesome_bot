import { expect, test } from 'vitest';
import { ownerFixture } from './helpers/owner-vk-fixture';
import { penekPrefix } from '../src/channels/vk/outbound-text';
import { createVkOutbound } from '../src/channels/vk/outbound';

test('Пенёк подписывает единый ответ только в личке привязки, подпись входит в лимит и сохраняет маршрут', async () => {
  const f = await ownerFixture();
  try {
    const outbound = createVkOutbound({ groupId: 314, api: f.api, privateStore: f.store });
    const text = 'Я'.repeat(1500 - penekPrefix.length);
    const confirmed: string[] = [];
    const result = await outbound.send({
      chatId: 'vk:73',
      kind: 'answer',
      text,
      confirmPart: (part) => {
        confirmed.push(part.text);
      },
    });
    expect(result.kind).toBe('delivered');
    expect(f.sent).toHaveLength(1);
    expect(confirmed).toEqual([text]);
    const part = f.sent[0]!;
    expect(part.text).toBe(penekPrefix + text);
    expect(Buffer.byteLength(part.text)).toBeLessThanOrEqual(4000);
    const reply = await f.send('файл ещё раз', part);
    expect(reply.result?.reply?.cmid).toBe(part.conversation_message_id);
    // У низкоуровневой отправки без подготовленного файла нет разрешения дробить ответ.
    const oversized = await outbound.send({
      chatId: 'vk:73',
      kind: 'answer',
      text: text + '!',
      confirmPart() {},
    });
    expect(oversized.kind).toBe('failed');
    expect(f.sent).toHaveLength(1);
    await outbound.send({
      chatId: 'vk:84',
      kind: 'answer',
      text: 'обычный ответ',
      confirmPart() {},
    });
    expect(f.sent.at(-1)?.text).toBe('обычный ответ');
  } finally {
    await f.close();
  }
});

test('длинный ответ OpenClaw, новая ссылка на файл и повтор с теми же random_id', async () => {
  const f = await ownerFixture();
  try {
    const { m } = await f.send('планы');
    const row = f.store.next()!;
    expect(row.cmid).toBe(m.cmid);
    const reply = { text: 'Сейчас. '.repeat(890), files: [] };
    await f.messages.publish(row, reply, f.store, f.guard);
    const sent = [...f.sent];
    expect(sent.length).toBeGreaterThan(2);
    await f.messages.publish(row, reply, f.store, f.guard);
    expect(f.sent).toEqual(sent);
    f.store.finish(row.cmid, row.epoch);
    for (const part of sent) {
      expect(part.text.startsWith('[OpenClaw] ')).toBe(true);
      expect(Buffer.byteLength(part.text)).toBeLessThanOrEqual(4000);
      const { m } = await f.send('ещё', part);
      expect(f.store.next()?.cmid).toBe(m.cmid);
      f.store.finish(m.cmid, f.epoch);
    }
    const file = await f.messages.publishOwner(
      f.epoch,
      'test-file',
      { role: 'bot' },
      ['[Пенёк] Файл'],
      f.store,
      f.guard,
    );
    expect(file).toBe(true);
    const document = f.sent.at(-1)!;
    document.attachments = [{ type: 'doc', doc: { id: 123, owner_id: -314 } }];
    const response = await f.send('Сделай PDF', document);
    expect(response.result?.reply?.hasDocument).toBe(true);
  } finally {
    await f.close();
  }
});

test('потерянный ответ VK ищется по random_id. Каждая часть уведомления продолжает одно задание', async () => {
  const f = await ownerFixture();
  try {
    f.loseReceipt();
    const note = {
      id: 'n',
      thread: 'a',
      question: 'q',
      title: 'Проект',
      text: 'Описание задачи. '.repeat(420),
    };
    expect(await f.router.notify(f.epoch, note)).toBe(true);
    const parts = [...f.sent];
    expect(parts.length).toBeGreaterThan(2);
    expect(await f.router.notify(f.epoch, note)).toBe(true);
    expect(f.sent).toHaveLength(parts.length);
    for (const part of parts) {
      expect(part.text).toMatch(/^\[Codex · Проект\]/u);
      expect(Buffer.byteLength(part.text)).toBeLessThanOrEqual(4000);
      expect(f.store.owner.author(f.epoch, part.conversation_message_id)).toMatchObject({
        role: 'codex',
        thread: 'a',
        question: 'q',
      });
    }
    expect(await f.router.notify(f.epoch, { ...note, thread: 'b' })).toBe(false);
  } finally {
    await f.close();
  }
});

test('удалённый исходник не возвращается из копии VK, а активная цитата ссылается на нужное обращение', async () => {
  const f = await ownerFixture();
  try {
    const first = await f.send('сделай файл');
    const row = f.store.next()!;
    await f.messages.publish(row, { text: 'файл готов', files: [] }, f.store, f.guard);
    const original = f.sent[0]!;
    f.store.finish(row.cmid, f.epoch);
    await f.send('проверь', { ...original, text: 'неподтверждённая копия' });
    const active = f.store.next()!;
    const answer = await f.messages.input(active, f.store, f.guard);
    expect(answer).toMatchObject({
      text:
        'проверь\nЦитата ответа на запрос №' +
        first.m.cmid +
        ' в этой личке: [OpenClaw] файл готов',
    });
    f.store.finish(active.cmid, f.epoch);
    f.rows.delete(original.conversation_message_id);
    await f.send('ещё раз', original);
    expect(await f.messages.input(f.store.next()!, f.store, f.guard)).toMatchObject({
      text: 'ещё раз',
    });
  } finally {
    await f.close();
  }
});
