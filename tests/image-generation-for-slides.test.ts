import { selectDocument } from './helpers/document-operation';
import { expect, test, vi } from 'vitest';
import type { GenerateImage } from '../src/contracts/image-generation';
import type { DocumentOutput } from '../src/contracts/message-document';
import { answer, chat, fixture, group, peer } from './helpers/application-response-fixture';

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=';
const frame = (title: string, description: string) => ({
  title,
  bullets: ['Контрольная подпись.'],
  illustration: { kind: 'generate', description },
});
const plan = {
  title: 'Побережье',
  slides: [frame('Маяк', 'Маяк в тумане'), frame('Лодка', 'Лодка ночью')],
};

test.each([false, true])(
  'все иллюстрации резервируются до первого вызова, лимит исчерпан=%s',
  async (limited) => {
    const generate = vi.fn<GenerateImage>();
    const uploadDocument = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_51',
    );
    const app = await fixture({ documentFetch: vi.fn(), generateImage: generate, uploadDocument });
    try {
      if (limited) {
        const used = app.db.prepare(`INSERT INTO image_generation_attempts
        (chat_id,generation,user_id,ordinal,held_at,attempted_at,state)
        VALUES(?,?,?,?,?,?,'ready')`);
        for (let index = 0; index < 9; index++)
          used.run(chat, app.scope.generation, 'vk:41', index, app.start, app.start);
      }
      generate.mockImplementation(async (_description, size) => {
        expect(size).toBe('1536x1024');
        expect(
          app.db
            .prepare('SELECT count(*) FROM image_generation_attempts WHERE job_id IS NOT NULL')
            .pluck()
            .get(),
        ).toBe(2);
        return {
          kind: 'ready',
          photo: { mediaType: 'image/png', base64: image },
          outputTokens: 100,
        };
      });
      app.complete.mockResolvedValue({ ...answer, text: JSON.stringify(plan) });
      const id = app.submit(
        '[club314|Пенёк] /презентация 2 Сделай презентацию на 2 слайда. Нарисуй маяк и лодку для двух слайдов.',
      );
      expect((await app.trace(id, 8500)).payload.publication.status).toBe('delivered');
      if (limited) {
        expect(generate).not.toHaveBeenCalled();
        expect(uploadDocument).not.toHaveBeenCalled();
        expect(app.sends.at(-1)?.text).toContain('Доступно новых рисунков: 1');
        expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(
          9,
        );
      } else {
        expect(generate).toHaveBeenCalledTimes(2);
        expect(uploadDocument).toHaveBeenCalledTimes(1);
        const file = uploadDocument.mock.calls[0]?.[1];
        expect(file?.name).toBe('presentation.pptx');
        expect(Buffer.from(file!.bytes).includes(Buffer.from('ppt/media/'))).toBe(true);
        const replies = app.sends.filter(
          (sent) => sent.peer_id === peer && sent.reply_message?.conversation_message_id === id,
        );
        expect(replies).toHaveLength(1);
        expect(replies[0]?.attachments).toEqual([
          { type: 'doc', doc: { owner_id: -group, id: 51 } },
        ]);
        expect(
          app.db
            .prepare(
              'SELECT count(*) FROM image_generation_attempts WHERE photo IS NULL AND attempted_at IS NOT NULL',
            )
            .pluck()
            .get(),
        ).toBe(2);
      }
    } finally {
      await app.close();
    }
  },
  15_000,
);

test('цитата о рисунке в теме презентации не запускает платный вызов', async () => {
  const generateImage = vi.fn<GenerateImage>();
  const uploadDocument = vi.fn(async () => 'doc-' + group + '_54');
  const app = await fixture({ documentFetch: vi.fn(), generateImage, uploadDocument });
  try {
    selectDocument(app, { operation: 'presentation', slides: 2 });
    app.complete.mockResolvedValue({ ...answer, text: JSON.stringify(plan) });
    const id = app.submit('[club314|Пенёк] Сделай презентацию на 2 слайда о фразе «Нарисуй маяк».');
    expect((await app.trace(id, 7000)).payload.publication.status).toBe('delivered');
    expect(uploadDocument).toHaveBeenCalledOnce();
    expect(generateImage).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('презентация с рисунками требует команды и не превышает подтверждённый объём', async () => {
  const generateImage = vi.fn<GenerateImage>();
  const uploadDocument = vi.fn(async () => 'doc-' + group + '_55');
  const app = await fixture({ documentFetch: vi.fn(), generateImage, uploadDocument });
  try {
    selectDocument(app, { operation: 'presentation', slides: 2, drawings: true });
    const suggestion = app.submit('[club314|Пенёк] Нужны слайды с двумя рисунками.');
    await app.trace(suggestion, 7000);
    expect(app.sends.at(-1)?.text).toContain('/презентация ');
    expect(app.complete).toHaveBeenCalledTimes(2);
    app.complete.mockResolvedValue({ ...answer, text: JSON.stringify(plan) });
    const id = app.submit('[club314|Пенёк] /презентация 1 Нарисуй маяк на 2 слайдах.');
    await app.trace(id, 7000);
    expect(app.sends.at(-1)?.text).toContain('Лимит рисунков для этой презентации не подтверждён');
    expect(uploadDocument).not.toHaveBeenCalled();
    expect(generateImage).not.toHaveBeenCalled();
    expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 18000);
