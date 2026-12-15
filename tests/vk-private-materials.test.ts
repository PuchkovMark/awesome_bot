import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { storageFixture } from './helpers/storage-fixture';
import { controlsStand } from './helpers/private-controls-stand';
import { parseBridgeReply } from '../src/channels/vk/private-bridge';
import { waveFile } from '../src/speech/openai';

const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const moduleUrl = new URL('../ops/openclaw/private-bridge/materials.mjs', import.meta.url);
const item = () => ({
  epoch: randomUUID(),
  community: 314,
  owner: 73,
  peer: 73,
  cmid: 42,
  acceptedAt: Date.now(),
});
test('версии по имени, текущая привязка, недоставленный материал, удаление и подмена ссылкой', async () => {
  const { materialStore } = await import(moduleUrl.href);
  const files = storageFixture();
  const db = new DatabaseSync(':memory:');
  const first = item(),
    second = item();
  const name = 'Смета.txt';
  const dir = (scope: ReturnType<typeof item>) =>
    join(files.directory, '.vk-private', scope.epoch, String(scope.cmid));
  try {
    const store = materialStore(db, files.directory);
    for (const [scope, origin] of [
      [first, 'received'],
      [{ ...first, cmid: 43 }, 'ready'],
      [second, 'received'],
    ] as const) {
      await mkdir(dir(scope), { recursive: true });
      await writeFile(join(dir(scope), name), scope.epoch);
      store.record(scope, origin, 1, name, {
        name,
        data: Buffer.from(scope.epoch).toString('base64'),
      });
    }
    expect(store.find(first, 'смету')).toHaveLength(1);
    store.delivered({ ...first, cmid: 43 }, 65, [1]);
    expect(store.find(first, 'смету')).toHaveLength(2);
    expect(store.find(second, 'смету')).toHaveLength(1);
    const ask = { ...first, cmid: 51 };
    const response = await store.select(ask, 'найди смету и пришли её ещё раз');
    expect(response.text).toContain('Смета.txt');
    expect(response.text).not.toContain(files.directory);
    expect(response.files).toHaveLength(0);
    store.delivered(ask, 68, []);
    expect(
      (await store.select({ ...second, cmid: 52, replyTo: 68 }, 'пришли 1')).files,
    ).toHaveLength(0);
    const chosen = await store.select({ ...first, cmid: 52, replyTo: 68 }, 'пришли 1');
    expect(chosen.files[0].data).toBe(Buffer.from(first.epoch).toString('base64'));
    const local = join(dir({ ...first, cmid: 43 }), name);
    await rm(local);
    expect((await store.verify({ ...first, cmid: 52 }, chosen)).files).toHaveLength(0);
    await symlink(join(dir(second), name), local);
    expect((await store.verify({ ...first, cmid: 52 }, chosen)).files).toHaveLength(0);
  } finally {
    db.close();
    files.cleanup();
  }
});

test.each([true, false])(
  'фото и голос публикуются только при подтверждённой поддержке %s',
  async (enabled) => {
    let marker = '',
      text = '';
    const s = await controlsStand(
      {
        async run(args: { message: string; extraSystemPrompt: string }) {
          marker = args.message;
          const directory = /создай его в (.+?) и выведи/u.exec(args.extraSystemPrompt)![1]!;
          const png = join(directory, 'фото.png'),
            voice = join(directory, 'голос.wav');
          await writeFile(png, tinyPng);
          await writeFile(voice, waveFile(Buffer.from([0, 0, 1, 1])));
          text = 'Материалы.\nMEDIA: ' + png + '\nMEDIA: ' + voice;
          return { runId: 'media' };
        },
        waitForRun: async () => ({
          status: 'ok',
          terminalReply: { disposition: 'visible', text: 'Материалы.' },
        }),
        getSessionMessages: async () => ({
          messages: [
            { role: 'user', content: marker },
            { role: 'assistant', content: text },
          ],
        }),
      },
      false,
      false,
      enabled,
    );
    try {
      s.send('Подготовь фото и озвучь ответ голосом');
      await s.wait(() => s.find('голос.wav'));
      expect(s.uploads).toEqual(enabled ? ['photo', 'voice'] : []);
      for (const name of ['фото.png', 'голос.wav'])
        expect(s.find(name)?.text).toContain(enabled ? 'Файл «' : 'Не удалось передать «');
    } finally {
      await s.close();
    }
  },
);
test('тип проверяется по содержимому, ограничения моста считаются по байтам', async () => {
  const { materialType } = await import(moduleUrl.href);
  const text = (length: number) => ({
    type: 'text/plain',
    name: 'test.txt',
    data: Buffer.alloc(length, 65).toString('base64'),
  });
  expect(materialType('voice.wav', waveFile(Buffer.from([0, 0, 1, 1])))).toBe('audio/wav');
  expect(() => materialType('photo.png', Buffer.from('не фото'))).toThrow();
  expect(() => materialType('agenda.pptx', Buffer.from('PK'))).toThrow();
  expect(() => materialType('draft.exe', Buffer.from('abc'))).toThrow();
  expect(() => materialType('новый.txt', Buffer.alloc(8 * 1024 * 1024 + 1, 65))).toThrow();
  expect(parseBridgeReply({ text: 'файлы', files: Array(10).fill(text(4)) })?.files.length).toBe(
    10,
  );
  expect(parseBridgeReply({ text: 'файлы', files: Array(11).fill(text(4)) })).toBeUndefined();
  const max = text(8 * 1024 * 1024);
  expect(parseBridgeReply({ text: 'файлы', files: [max, max] })?.files.length).toBe(2);
  expect(parseBridgeReply({ text: 'файлы', files: [max, max, text(1)] })).toBeUndefined();
  expect(parseBridgeReply({ text: 'файл', files: [text(8 * 1024 * 1024 + 1)] })).toBeUndefined();
});
test.each([false, true])(
  'OpenClaw выдаёт две части по просьбе, при потере ответа %s сверяет доставку',
  async (loss) => {
    let marker = '',
      text = '';
    const run = vi.fn(async (args: { message: string; extraSystemPrompt: string }) => {
      marker = args.message;
      const directory = /создай его в (.+?) и выведи/u.exec(args.extraSystemPrompt)![1]!;
      const pptx = join(directory, 'слайды.pptx'),
        pdf = join(directory, 'слайды.pdf');
      const { default: Presentation } = await import('pptxgenjs');
      const deck = new Presentation();
      deck.addSlide().addText('Тест');
      await deck.writeFile({ fileName: pptx });
      await writeFile(pdf, '%PDF-1.4\n%%EOF');
      text = 'Подготовлено.\nMEDIA: ' + pptx + '\nMEDIA: ' + pdf;
      return { runId: 'file' };
    });
    const s = await controlsStand({
      run,
      waitForRun: async () => ({
        status: 'ok',
        terminalReply: { disposition: 'visible', text: 'Подготовлено.' },
      }),
      getSessionMessages: async () => ({
        messages: [
          { role: 'user', content: marker },
          { role: 'assistant', content: text },
        ],
      }),
    });
    try {
      if (loss) s.loseResponse('слайды.pdf');
      s.send('Сделай презентацию');
      await s.wait(() => s.find('В каком формате'));
      s.click(s.find('В каком формате')!, 3, 'choice');
      await s.wait(
        () => s.find(loss ? 'Не удалось передать «слайды.pdf»' : 'Файл «слайды.pdf»'),
        8000,
      );
      if (loss) {
        const { binding } = await s.tick();
        await s.wait(() => s.turns.jobs.list(binding).length === 0);
        expect(s.uploads).toEqual(['слайды.pptx', 'слайды.pdf']);
        expect(s.turns.materials.find(binding, 'слайды.pdf')).toHaveLength(0);
        expect(s.turns.materials.find(binding, 'слайды.pptx')).toHaveLength(1);
        expect(new Set(s.submitted).size).toBe(s.submitted.length);
        expect(run).toHaveBeenCalledTimes(1);
        return;
      }
      expect(marker).toContain('PPTX и PDF');
      expect(s.uploads).toEqual(['слайды.pptx', 'слайды.pdf']);
      s.send('Найди файл слайды.pdf');
      await s.wait(() => s.find('Для отправки ответьте'));
      expect(s.uploads).toHaveLength(2);
      s.send('Пришли 1', s.find('Для отправки ответьте'));
      await s.wait(() => s.uploads.length === 3);
      expect(s.uploads.at(-1)).toBe('слайды.pdf');
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      await s.close();
    }
  },
  18000,
);
