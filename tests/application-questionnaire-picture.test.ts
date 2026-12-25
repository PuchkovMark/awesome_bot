import Database from 'better-sqlite3';
import { questionnaireFields } from '../src/storage/questionnaire-fields';
import { reconcileStagedPersonalData } from '../src/storage/personal-data-restore';
import { storageFixture } from './helpers/storage-fixture';
import { expect, test, vi } from 'vitest';
import { standardFixture as fixture, chat, peer } from './helpers/application-response-fixture';
import { photoAttachment, photoResponse, testPhotoBytes } from './helpers/vk-photos';
import type { GenerateImage } from '../src/contracts/image-generation';

test.each([
  ['upload', '/анкета фото'],
  ['archive', '/анкета фото'],
  ['submitted', '/анкета фото'],
  ['upload', 'Пенёк, прикрепи эту картинку к моей анкете'],
  ['submitted', 'Пенёк, прикрепи эту картинку к моей анкете'],
  ['upload', 'Пенёк, добавь в мою анкету'],
  ['submitted', '[club314|Пенёк] Добавь в мою анкету'],
  ['archive', 'Закрепи этот рисунок в моей анкете'],
  ['upload', 'Вот эту картину сохранить в анкету'],
  ['submitted', 'Вот эту картину сохранить в анкету'],
] as const)(
  'фотография анкеты, выбор, подтверждение автора и снятие, источник %s, запрос %s',
  async (kind, request) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue({
      kind: 'ready',
      photo: { mediaType: 'image/png', base64: testPhotoBytes[0] },
    });
    const uploadReplyPhoto = vi.fn(async () => 'photo-314_45');
    const app = await fixture({
      greetings: { members: [41, 42] },
      maintainLease: true,
      threshold: 50,
      uploadReplyPhoto,
      generateImage,
      photoFetch: async () => photoResponse(),
    });
    const wait = (fn: () => void) => vi.waitFor(fn, { timeout: 18000 });
    const snapshot = storageFixture();
    function checkRestoredImage(expected: number) {
      const stage = new Database(snapshot.path);
      const authority = new Database(app.db.name, { readonly: true });
      try {
        stage.pragma('foreign_keys=ON');
        reconcileStagedPersonalData(stage, authority, Date.now());
        expect(
          stage
            .prepare(
              'SELECT count(*) FROM questionnaire_pictures WHERE image IS NOT NULL AND attempt IS NULL AND submitted_fact IS NOT NULL',
            )
            .pluck()
            .get(),
        ).toBe(expected);
        expect(
          stage.prepare('SELECT count(*) FROM questionnaire_picture_choices').pluck().get(),
        ).toBe(0);
        expect(
          stage.prepare('SELECT count(*) FROM submitted_questionnaire_fields').pluck().get(),
        ).toBe(2);
        expect(stage.pragma('foreign_key_check')).toEqual([]);
        expect(
          questionnaireFields(stage, app.scope, 'vk:41', Date.now(), 0).pairs.map((p) => p.answer),
        ).toEqual(['Ирина']);
        if (expected === 0) {
          // Более ранний снимок не содержит ограничения видимости города.
          stage
            .prepare(
              "DELETE FROM profile_facts WHERE change_kind='visibility' AND field_key='city'",
            )
            .run();
          reconcileStagedPersonalData(stage, authority, Date.now());
          expect(
            stage.prepare('SELECT count(*) FROM submitted_questionnaire_fields').pluck().get(),
          ).toBe(1);
          expect(
            questionnaireFields(stage, app.scope, 'vk:41', Date.now(), 0).pairs.map(
              (p) => p.answer,
            ),
          ).toEqual(['Ирина']);
        }
      } finally {
        stage.close();
        authority.close();
      }
    }
    try {
      await wait(() =>
        expect(
          app.db
            .prepare("SELECT status FROM chat_participants WHERE user_id='vk:41'")
            .pluck()
            .get(),
        ).toBe('present'),
      );
      if (kind === 'submitted') {
        app.at(1000);
        const original = app.submit('Имя: Ирина\nГород (только боту): Тула', 41);
        await app.journaled(original);
        await app.published(app.submit('Пенёк, сохрани эту анкету', 42, app.message(original)));
        app.at(3000);
        app.submit('/анкета', 41);
        await wait(() => expect(app.sends.at(-1)?.text).toContain('Ирина'));
        expect(app.sends.at(-1)?.text).toContain('/анкета фото');
        expect(app.sends.at(-1)?.text).not.toContain('Тула');
        expect(app.db.prepare('SELECT * FROM questionnaire_progress').all()).toHaveLength(0);
      } else
        app.db
          .prepare(
            "INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state,answers) VALUES(?,?,'vk:41','one','test','{}','completed','[]')",
          )
          .run(chat, app.scope.generation);
      app.at(5000);
      if (kind === 'archive') {
        const drawing = app.submit('[club314|Пенёк] /нарисуй кота');
        await app.trace(drawing, 15000);
        expect(app.sends.at(-1)?.attachments).toHaveLength(1);
        app.at(14000);
        const parent = app.message(app.sends.at(-1)!.conversation_message_id);
        app.submit(request, 41, parent);
      } else {
        const photo = photoAttachment(8);
        app.submit(
          '[club314|Пенёк] Прикрепи фото к моей анкете',
          41,
          undefined,
          peer,
          false,
          undefined,
          [photo],
        );
        await wait(() => expect(app.sends.at(-1)?.text).toContain('своё фото'));
        app.at(8000);
        photo.photo.owner_id = 41;
        const parent = request.startsWith('Вот ')
          ? app.message(app.sends.at(-1)!.conversation_message_id)
          : undefined;
        const selection = app.submit(request, 41, parent, peer, false, undefined, [photo]);
        await app.journaled(selection);
        app.replay(selection);
      }
      const code = () =>
        app.sends.at(-1)?.text.match(/\/анкета фото подтвердить [a-f0-9]{16}/u)?.[0];
      const saved = () =>
        app.db
          .prepare('SELECT count(*) FROM questionnaire_pictures WHERE image IS NOT NULL')
          .pluck()
          .get();
      if (kind === 'archive') {
        await wait(() => expect(code(), app.sends.at(-1)?.text).toBeDefined());
        expect(app.sends.at(-1)?.text).toContain('30 дней');
        const accept = code()!;
        expect(app.sends.filter((s) => s.text.includes(accept))).toHaveLength(1);
        expect(saved()).toBe(0);
        app.at(18000);
        app.submit(accept, 42);
        await wait(() => expect(app.sends.at(-1)?.text).toContain('Не удалось подтвердить'));
        expect(saved()).toBe(0);
        app.at(21000);
        app.submit(accept);
        await wait(() => expect(app.sends.at(-1)?.text).toContain('в анкете сохранил'));
        expect(saved()).toBe(1);
        app.at(25000);
        app.submit(accept);
        await wait(() => expect(app.sends.at(-1)?.text).toContain('уже применён'));
      } else {
        await wait(() => expect(app.sends.at(-1)?.text).toContain('в анкете сохранил'));
        expect(code()).toBeUndefined();
        expect(saved()).toBe(1);
        expect(app.complete).not.toHaveBeenCalled();
        expect(app.db.prepare('SELECT * FROM questionnaire_picture_choices').get()).toBeUndefined();
        expect(
          app.db
            .prepare("SELECT count(*) FROM questionnaire_operations WHERE action='picture'")
            .pluck()
            .get(),
        ).toBe(1);
      }
      if (kind === 'submitted') {
        app.at(29000);
        const next = photoAttachment(9);
        next.photo.owner_id = 41;
        const revision = () =>
          app.db.prepare('SELECT revision FROM questionnaire_pictures').pluck().get();
        const previous = revision();
        const selection = app.submit(
          'Пенёк, замени фото в моей анкете',
          41,
          undefined,
          peer,
          false,
          undefined,
          [next],
        );
        await app.published(selection);
        expect(app.sends.at(-1)?.text).toContain('в анкете сохранил');
        expect(code()).toBeUndefined();
        expect(saved()).toBe(1);
        expect(revision()).not.toBe(previous);
        expect(
          app.db
            .prepare("SELECT count(*) FROM questionnaire_operations WHERE action='picture'")
            .pluck()
            .get(),
        ).toBe(2);
      }
      app.at(31 * 86400000);
      const n = app.sends.length;
      const viewRequest = app.submit('/анкета показать @id41', 42);
      await wait(() => expect(app.sends.slice(n).some((r) => !!r.attachments?.length)).toBe(true));
      await wait(() =>
        expect(app.sends.at(-1)?.text).toContain(
          kind === 'submitted' ? 'Ирина' : 'Нет публичных ответов',
        ),
      );
      expect(app.sends.at(-1)?.text).not.toContain('Тула');
      expect(app.sends.slice(n)).toHaveLength(1);
      expect(app.sends[n]?.reply_message?.conversation_message_id).toBe(viewRequest);
      expect(app.sends[n]?.attachments).toHaveLength(1);
      app.at(31 * 86400000 + 6000);
      app.submit('/анкета фото снять');
      await wait(() => expect(code()).toBeDefined());
      if (kind === 'submitted') {
        await app.db.backup(snapshot.path);
        checkRestoredImage(1);
      }
      app.at(31 * 86400000 + 12000);
      app.submit(code()!);
      await wait(() => expect(app.sends.at(-1)?.text).toContain('из анкеты снял'));
      expect(saved()).toBe(0);
      expect(generateImage).toHaveBeenCalledTimes(kind === 'archive' ? 1 : 0);
      if (kind === 'submitted') {
        checkRestoredImage(0);
        expect(app.db.prepare('SELECT * FROM questionnaire_progress').all()).toHaveLength(0);
        expect(app.db.prepare('SELECT * FROM submitted_questionnaire_fields').all()).toHaveLength(
          2,
        );
      } else
        expect(app.db.prepare('SELECT answers FROM questionnaire_progress').pluck().get()).toBe(
          '[]',
        );
    } finally {
      snapshot.cleanup();
      await app.close();
    }
  },
  120000,
);

test('новое фото в ответе на рисунок имеет приоритет. При потере фото рисунок не подставляется', async () => {
  let loseSource = () => {};
  const app = await fixture({
    greetings: { members: [41, 42] },
    maintainLease: true,
    threshold: 50,
    generateImage: async () => ({
      kind: 'ready',
      photo: { mediaType: 'image/png', base64: testPhotoBytes[0] },
    }),
    uploadReplyPhoto: async () => 'photo-314_45',
    photoFetch: async () => {
      loseSource();
      return photoResponse(1);
    },
  });
  const waitForReply = (part: string) =>
    vi.waitFor(() => expect(app.sends.at(-1)?.text).toContain(part), { timeout: 18000 });
  const choice = () =>
    app.db.prepare('SELECT user_id,photo_ref,drawing_id FROM questionnaire_picture_choices').all();
  const picture = () => app.db.prepare('SELECT revision,image FROM questionnaire_pictures').get();
  const command = () => app.sends.at(-1)!.text.match(/\/анкета фото подтвердить [a-f0-9]{16}/u)![0];
  try {
    for (const user of ['vk:41', 'vk:42'])
      app.db
        .prepare(
          "INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state,answers) VALUES(?,?,?,'one','test','{}','completed','[]')",
        )
        .run(chat, app.scope.generation, user);
    app.at(5000);
    await app.trace(app.submit('[club314|Пенёк] /нарисуй сову'), 18000);
    const parent = app.message(app.sends.at(-1)!.conversation_message_id);
    const request = 'Пенёк, прикрепи эту картинку к моей анкете';
    app.at(14000);
    app.submit(request, 42, parent);
    await waitForReply('свой рисунок');
    expect(choice()).toEqual([]);
    // В подборке доступен только первый рисунок. Автоматически выбирать его нельзя.
    app.db
      .prepare(
        "UPDATE messages SET attachment_count=2 WHERE chat_id=? AND role='assistant' AND platform_message_id=?",
      )
      .run(chat, String(parent.conversation_message_id));
    app.at(18000);
    app.submit(request, 41, parent);
    await waitForReply('укажите номер');
    expect(choice()).toEqual([]);
    app.at(20000);
    app.submit('/анкета фото 1', 41, parent);
    await waitForReply('15 минут');
    app.at(22000);
    app.submit(command());
    await waitForReply('в анкете сохранил');
    const previous = picture();
    expect(previous).toBeDefined();
    const photos = [photoAttachment(8), photoAttachment(9)];
    for (const { photo } of photos) photo.owner_id = 41;
    app.at(26000);
    app.submit(request, 41, parent, peer, false, undefined, photos);
    await waitForReply('свой рисунок');
    expect(choice()).toEqual([]);
    app.at(30000);
    const selection = app.submit(request, 41, parent, peer, false, undefined, photos.slice(0, 1));
    loseSource = () => app.hideVkMessage(selection);
    await app.journaled(selection);
    await app.emptyPoll();
    await vi.waitFor(() => expect(picture()).toEqual(previous));
    expect(choice()).toEqual([]);
    expect(
      app.db.prepare("SELECT * FROM questionnaire_operations WHERE action='picture'").get(),
    ).toBeUndefined();
    expect(picture()).toEqual(previous);
  } finally {
    await app.close();
  }
}, 90000);
