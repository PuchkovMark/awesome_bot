import { expect, test, vi } from 'vitest';
import type { GenerateImage } from '../src/contracts/image-generation';
import type { LlmClient, LlmResult } from '../src/llm/types';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { fixture, answer, peer, until } from './helpers/application-response-fixture';
import { ownerFixture } from './helpers/owner-vk-fixture';
import { photoAttachment, photoResponse, testPhotoBytes } from './helpers/vk-photos';

const draw: LlmResult = {
  kind: 'tool_calls',
  text: null,
  usage: answer.usage,
  calls: [{ name: 'generate_image', id: 'draw', arguments: '{"description":"лодка ночью"}' }],
};
const question = 'Уточним, нужен ли сейчас рисунок?';
const invalid = 'Модель не вернула допустимый ответ.';
const unknown =
  'Не удалось подтвердить результат генерации. Этот запрос учитывается в лимите рисунков.';
const ready = {
  kind: 'ready',
  photo: { mediaType: 'image/png', base64: testPhotoBytes[1] },
} as const;

async function drawingApp(withPhoto = false) {
  const wording = vi
    .fn<LlmClient['complete']>()
    .mockResolvedValue({ ...answer, text: 'Привет!\n{{data}}' });
  const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
  const uploadReplyPhoto = vi.fn(async () => 'photo-314_45');
  const app = await fixture({
    personaClient: { complete: wording },
    generateImage,
    uploadReplyPhoto,
    photoFetch: async () => photoResponse(),
    maintainLease: true,
    ...(withPhoto
      ? { model: 'deepseek-v4.1-flash', modelContextTokens: 1_000_000 }
      : { modelContextTokens: 64000 }),
  });
  const charged = () =>
    app.db
      .prepare('SELECT count(*) FROM image_generation_attempts WHERE attempted_at IS NOT NULL')
      .pluck()
      .get();
  const cost = () =>
    app.db
      .prepare(
        "SELECT count(*) FROM token_budget_attempts WHERE attempt_key LIKE 'wording:%' AND input_tokens=1 AND output_tokens=1",
      )
      .pluck()
      .get() as number;
  return { ...app, wording, generateImage, uploadReplyPhoto, charged, cost };
}

test.each([peer, 73])(
  'явно заданный ошибочный вызов инструмента и ответ о рисунке в диалоге %i',
  async (destination) => {
    const f = await drawingApp();
    const owner = destination === 73 ? await ownerFixture() : undefined;
    const user = owner ? 73 : 41;
    try {
      let request = '[club314|Пенёк] Не рисуй ничего';
      if (owner) {
        const hello = f.submit('Привет', 73, undefined, 73);
        await until(() => expect(f.sends.some((row) => row.peer_id === 73)).toBe(true));
        await f.trace(hello, 15000, 73);
        const scope = lifecycleBackend(f.storage).current('vk:73');
        await f.storage.versions.select(
          scope,
          'persona',
          { area: 'global', kind: 'persona', key: 'chipsik', version: 1 },
          null,
        );
        expect((await owner.send('OpenClaw, не рисуй ничего')).result).toBeUndefined();
        expect((await owner.send('Кодекс, не рисуй ничего')).result).toBeUndefined();
        const route = await owner.send('Пенёк, не рисуй ничего');
        expect(route.result?.text).toContain('не рисуй ничего');
        request = route.result!.text;
      }
      const cases = [
        ['NO', 'Я уже создал рисунок, показать?', invalid],
        ['NO', 'Как тебе получившийся рисунок?', invalid],
        ['NO', 'Я закончил работу!', invalid],
        ['NO', question, question],
        ['INVALID', 'Получил согласие, начинаю?', invalid],
        ['INVALID', question, question],
      ] as const;
      for (const [i, [verdict, text, expected]] of cases.entries()) {
        f.at((i + 1) * 65_000);
        const before = f.sends.length;
        const cost = f.cost();
        f.wording.mockClear().mockResolvedValueOnce({ ...answer, text });
        f.complete
          .mockClear()
          .mockResolvedValueOnce(draw)
          .mockResolvedValueOnce({ ...answer, text: verdict });
        const id = f.submit(request, user, undefined, destination);
        const trace = await f.trace(id, 15000, destination);
        expect(trace.payload.publication.status).toBe('delivered');
        expect(f.complete).toHaveBeenCalledTimes(2);
        expect(f.wording).toHaveBeenCalledOnce();
        expect(f.wording.mock.calls[0]![0].messages[0]!.text).toContain(owner ? 'Чипсик' : 'Макс');
        expect(f.cost()).toBe(cost + 1);
        const fact =
          verdict === 'NO'
            ? 'Заказ на рисунок не запущен.'
            : 'Не удалось проверить разрешение. Заказ не запущен.';
        expect(f.sends.slice(before)).toEqual([
          expect.objectContaining({ peer_id: destination, text: fact + ' ' + expected }),
        ]);
        expect(f.sends.at(-1)?.attachments?.length ?? 0).toBe(0);
        expect(f.generateImage).not.toHaveBeenCalled();
        expect(f.uploadReplyPhoto).not.toHaveBeenCalled();
        expect(f.charged()).toBe(0);
      }
    } finally {
      await owner?.close();
      await f.close();
    }
  },
  90000,
);

test.each(['DRAW', 'EDIT'])(
  'начатый заказ %s сохраняет расход и один исход',
  async (verdict) => {
    const f = await drawingApp(verdict === 'EDIT');
    try {
      const edit = verdict === 'EDIT';
      const caption = edit ? 'Вот изменённое фото.' : 'Лови мой рисунок!';
      const cases = [
        [{ kind: 'unknown' }, 'Я даже не начинал.\n{{data}}', unknown + ' ' + invalid],
        [{ kind: 'unknown' }, 'Увы.\n{{data}}', 'Увы.\n' + unknown],
        [ready, caption, caption],
        [ready, 'VK принял картинку!', ''],
        [
          { kind: 'rejected' },
          'Увы.\n{{data}}',
          'Увы.\nНе получилось создать рисунок. Попробуй повторить просьбу.',
        ],
      ] as const;
      for (const [i, [result, text, expected]] of cases.entries()) {
        f.at((i + 1) * 65_000);
        const before = f.sends.length;
        const cost = f.cost();
        f.generateImage.mockClear().mockResolvedValueOnce(result);
        f.uploadReplyPhoto.mockClear();
        f.wording.mockClear().mockResolvedValueOnce({ ...answer, text });
        f.complete
          .mockClear()
          .mockResolvedValueOnce(draw)
          .mockResolvedValueOnce({ ...answer, text: verdict });
        const id = f.submit(
          '[club314|Пенёк] ' + (edit ? 'добавь небу красок' : 'нарисуй лодку'),
          41,
          undefined,
          peer,
          false,
          undefined,
          edit ? [photoAttachment(6)] : [],
        );
        expect((await f.trace(id, 15000)).payload.publication.status).toBe('delivered');
        f.replay(id);
        await f.journaled(f.submit('спасибо'));
        expect(f.generateImage, f.sends.at(-1)?.text).toHaveBeenCalledOnce();
        if (edit)
          expect(f.generateImage.mock.calls[0]?.[3]).toEqual({
            mediaType: 'image/png',
            base64: testPhotoBytes[0],
          });
        else expect(f.generateImage.mock.calls[0]?.[3]).toBeUndefined();
        expect(f.charged()).toBe(result.kind === 'rejected' ? i : i + 1);
        expect(f.wording).toHaveBeenCalledOnce();
        expect(f.wording.mock.calls[0]![0].messages[0]!.text).toContain('Макс');
        expect(f.cost()).toBe(cost + 1);
        expect(f.uploadReplyPhoto).toHaveBeenCalledTimes(result.kind === 'ready' ? 1 : 0);
        if (result.kind === 'ready')
          expect(f.uploadReplyPhoto).toHaveBeenCalledWith(peer, ready.photo);
        expect(f.sends.slice(before)).toEqual([
          expect.objectContaining({ peer_id: peer, text: expected }),
        ]);
        expect(f.sends.at(-1)?.attachments ?? []).toEqual(
          result.kind === 'ready' ? [{ type: 'photo', photo: { owner_id: -314, id: 45 } }] : [],
        );
      }
    } finally {
      await f.close();
    }
  },
  90000,
);

test.each(['молчание', 'смена версии'])(
  'во время формулировки отказа — %s',
  async (change) => {
    const f = await drawingApp();
    try {
      f.complete.mockResolvedValueOnce(draw).mockResolvedValueOnce({ ...answer, text: 'NO' });
      f.wording.mockClear().mockImplementationOnce(async () => {
        if (change === 'молчание')
          await f.storage.chats.update(f.scope, { responseMode: 'silent' });
        else
          await f.storage.versions.select(
            f.scope,
            'persona',
            { area: 'global', kind: 'persona', key: 'alex', version: 1 },
            null,
          );
        return { ...answer, text: 'Я уже создал рисунок, показать?' };
      });
      const id = f.submit('[club314|Пенёк] Не рисуй ничего');
      expect((await f.trace(id, 15000)).payload.publication.status).toBe('suppressed');
      expect(f.wording).toHaveBeenCalledOnce();
      expect(f.generateImage).not.toHaveBeenCalled();
      expect(f.charged()).toBe(0);
      expect(f.sends).toEqual([]);
    } finally {
      await f.close();
    }
  },
  30000,
);
