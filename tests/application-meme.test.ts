import { memeCurrent } from '../src/app/meme-tool';
import { expect, test, vi } from 'vitest';
import type { PresentationImage } from '../src/contracts/presentation-image';
import type { LlmResult } from '../src/llm/types';
import { renderMeme } from '../src/tools/meme-render';
import { answer, fixture, mention, peer, until } from './helpers/application-response-fixture';

const call = (name: string, args: object): LlmResult => ({
  kind: 'tool_calls',
  text: null,
  usage: answer.usage,
  calls: [{ id: name, name, arguments: JSON.stringify(args) }],
});
const catalog = call('find_tools', { query: 'make_meme' });
const upload = () =>
  vi.fn<(peer: number, photo: PresentationImage) => Promise<string>>(async () => 'photo-314_7');
const joke = {
  source: 'current',
  scene: 'postpone',
  top: 'Переносим на пятницу',
  bottom: 'Год уточним',
};
const setup = (uploadReplyPhoto: ReturnType<typeof upload>, active = false) =>
  fixture({ modelContextTokens: 32768, uploadReplyPhoto, active, stopTimeoutMs: 150 });
test.each(['сделай', 'нарисуй'] as const)(
  'по просьбе «%s мем» одно фото, без второго ответа и оплаты',
  async (verb) => {
    const send = upload();
    const f = await setup(send);
    try {
      const delivery = verb === 'нарисуй';
      const chosen = delivery
        ? { source: 'reply', top: 'Едет курьер', bottom: 'За ним — весна', scene: 'waiting' }
        : { ...joke, source: 'reply' };
      const source = f.submit(delivery ? 'Курьер опять опоздал' : 'Снова перенесли на пятницу', 42);
      await f.journaled(source);
      f.complete.mockResolvedValueOnce(catalog).mockResolvedValueOnce(call('make_meme', chosen));
      const id = f.submit(mention + ' ' + verb + ' про это мем', 41, f.message(source));
      const trace = await f.trace(id, 12000);
      expect(
        send,
        JSON.stringify([
          trace.payload.resultKind,
          trace.payload.tools,
          trace.payload.publication,
          f.complete.mock.calls.map((c) => c[0].tools?.map((t) => t.name)),
        ]),
      ).toHaveBeenCalledOnce();
      expect(send.mock.calls[0]).toEqual([
        peer,
        await renderMeme(chosen.scene, chosen.top, chosen.bottom),
        ...send.mock.calls[0]!.slice(2),
      ]);
      expect(f.sends).toMatchObject([
        { peer_id: peer, text: '', attachments: [{ type: 'photo' }] },
      ]);
      expect(trace.payload.media).toContainEqual({
        operation: 'delivered_photo',
        source: 'generated',
        outcome: 'ok',
      });
      expect(trace.payload.media?.some((m) => m.operation === 'image_order')).toBe(false);
      f.replay(id);
      await f.journaled(f.submit('Спасибо!', 42));
      expect(f.sends).toHaveLength(1);
      expect(f.complete).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  },
  18000,
);
test('отказ по длине и попытка выдать другую цитату', async () => {
  const send = upload();
  const f = await setup(send);
  try {
    for (const [top, verbatim] of [
      ['Что-то своё', true],
      ['ещё '.repeat(60), false],
    ] as const) {
      f.complete
        .mockResolvedValueOnce(catalog)
        .mockResolvedValueOnce(call('make_meme', { ...joke, top, verbatim }));
      await f.trace(f.submit(mention + ' Сделай мем с точной подписью'), 12000);
      expect(f.sends.at(-1)?.text).toContain(verbatim ? 'дословно' : 'не помещается');
    }
    expect(send).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
}, 20000);
test('не публикует мем по удалённому первоисточнику', async () => {
  const send = upload();
  const f = await setup(send);
  try {
    const source = f.submit('Переносим?', 42);
    await f.journaled(source);
    const row = f.message(source);
    f.complete.mockResolvedValueOnce(catalog).mockImplementationOnce(async () => {
      f.hideVkMessage(source);
      return call('make_meme', { ...joke, source: 'reply' });
    });
    const id = f.submit(mention + ' Сделай про это мем', 41, row);
    await f.trace(id, 12000);
    expect(send).not.toHaveBeenCalled();
    expect(f.sends[0]?.text).toContain('исходную');
  } finally {
    await f.close();
  }
}, 18000);
test.each([true, false])(
  'инициатива по общей шутке, актуальна %s',
  async (current) => {
    const send = upload();
    const f = await setup(send, true);
    try {
      f.assess.mockResolvedValueOnce({ ...answer, text: 'ответить' });
      f.complete.mockImplementationOnce(async () => {
        if (!current) await f.journaled(f.submit('Уже решили. Теперь давайте серьёзно.', 42));
        return call('make_meme', joke);
      });
      const id = f.submit('А что если следующую встречу опять перенести на пятницу?');
      const trace = await f.trace(id, 14000);
      expect(
        send,
        JSON.stringify([
          trace.payload.tools,
          trace.payload.publication,
          f.complete.mock.calls.map((c) => c[0].tools?.map((t) => t.name)),
        ]),
      ).toHaveBeenCalledTimes(current ? 1 : 0);
      expect(f.sends).toHaveLength(current ? 1 : 0);
    } finally {
      await f.close();
    }
  },
  20000,
);
test('после перезапуска сверяет квитанцию без поиска и повторной публикации', async () => {
  const send = upload();
  const f = await setup(send);
  const receipt = f.holdReceipt((text) => text === '');
  try {
    f.complete.mockResolvedValueOnce(catalog).mockResolvedValueOnce(call('make_meme', joke));
    const id = f.submit(mention + ' Сделай мем про переносы');
    await until(() => expect(send).toHaveBeenCalledOnce());
    await receipt.entered;
    expect(f.db.prepare('SELECT count(*) FROM pending_web_photos').pluck().get()).toBe(1);
    await f.restart(true, [], { retainReceipt: true });
    receipt.release();
    const trace = await f.trace(id, 9000);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(f.complete).toHaveBeenCalledTimes(2);
    expect(f.sends).toHaveLength(1);
    expect(send).toHaveBeenCalledOnce();
  } finally {
    receipt.release();
    await f.close();
  }
}, 20000);

test('запрос возможностей и объяснение картинки оставляют текстовый ответ без загрузки', async () => {
  const send = upload();
  const f = await setup(send);
  try {
    for (const [question, text] of [
      ['Ты умеешь делать мемы?', 'Да, могу подписать картинку.'],
      ['Объясни этот мем про переносы', 'С датой определились, с годом пока нет.'],
    ] as const) {
      f.complete.mockResolvedValueOnce({ ...answer, text });
      await f.trace(f.submit(mention + ' ' + question), 12000);
      expect(f.sends.at(-1)?.text).toBe(text);
    }
    expect(send).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
}, 30000);

test('не прикладывает контакты участников и не отвечает по незнакомому источнику', async () => {
  const send = upload();
  const f = await setup(send);
  try {
    for (const params of [
      { ...joke, bottom: 'Телефон 8 999 333 22 11' },
      { ...joke, source: 'history8888' },
    ]) {
      f.complete.mockResolvedValueOnce(catalog).mockResolvedValueOnce(call('make_meme', params));
      await f.trace(f.submit(mention + ' Сделай мем про переносы'), 12000);
      expect(f.sends.at(-1)?.text).toMatch(/без контактов|Не вижу исходную/);
    }
    expect(send).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
}, 30000);

test('потеря ответа VK после публикации мема не порождает вторую попытку', async () => {
  const send = upload();
  const f = await setup(send);
  try {
    f.failSend((text) => (text === '' ? 'unknownAfterDelivery' : undefined));
    f.complete.mockResolvedValueOnce(catalog).mockResolvedValueOnce(call('make_meme', joke));
    const id = f.submit(mention + ' Сделай мем про переносы');
    await f.trace(id, 15000);
    f.replay(id);
    await f.journaled(f.submit('Спасибо!', 42));
    expect(send).toHaveBeenCalledOnce();
    expect(f.sends).toHaveLength(1);
    expect(f.sends[0]?.text).toBe('');
    expect(f.complete).toHaveBeenCalledTimes(2);
  } finally {
    await f.close();
  }
}, 25000);

test('при возобновлении инициативы смена темы без Ответить отменяет шутку', async () => {
  const f = await setup(upload());
  try {
    const first = f.submit('Ещё один перенос?', 42);
    await f.journaled(first);
    const row = (await f.storage.messages.list(f.scope, { limit: 5 })).find(
      (m) => m.messageId === String(first),
    )!;
    const work = {
      scope: f.scope,
      messageId: row.id,
      route: { kind: 'initiative', mode: 'active', isGroupChat: true, cause: 'group_reply_gate' },
    } as const;
    expect(memeCurrent(f.storage, work)).toBe(true);
    await f.journaled(f.submit('Поезд в Самару теперь отправляется с другой платформы.', 43));
    expect(memeCurrent(f.storage, work)).toBe(false);
    expect(
      memeCurrent(f.storage, {
        ...work,
        route: { kind: 'mention', mode: 'normal', isGroupChat: true },
      }),
    ).toBe(true);
  } finally {
    await f.close();
  }
}, 15000);
