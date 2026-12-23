import Database from 'better-sqlite3';
import { questionnaireFields } from '../src/storage/questionnaire-fields';
import { reconcileStagedPersonalData } from '../src/storage/personal-data-restore';
import { storageFixture } from './helpers/storage-fixture';
import { expect, test, vi } from 'vitest';
import { standardFixture as fixture, chat, peer } from './helpers/application-response-fixture';
import { photoAttachment, photoResponse, testPhotoBytes } from './helpers/vk-photos';
import type { GenerateImage } from '../src/contracts/image-generation';

test.each(['upload', 'archive', 'submitted'])(
  'фотография анкеты, выбор, подтверждение автора и снятие, источник %s',
  async (kind) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue({
      kind: 'ready',
      photo: { mediaType: 'image/png', base64: testPhotoBytes[0] },
    });
    const uploadReplyPhoto = vi.fn(async () => 'photo-314_45');
    const app = await fixture({
      profileNotice: 'Тестовый профиль.',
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
        await app.published(app.submit('/сохранить-анкету', 42, app.message(original)));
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
        app.submit('/анкета фото', 41, parent);
      } else {
        const photo = photoAttachment(8);
        app.submit('/анкета фото', 41, undefined, peer, false, undefined, [photo]);
        await wait(() => expect(app.sends.at(-1)?.text).toContain('своё фото'));
        app.at(8000);
        photo.photo.owner_id = 41;
        app.submit('/анкета фото', 41, undefined, peer, false, undefined, [photo]);
      }
      const code = () =>
        app.sends.at(-1)?.text.match(/\/анкета фото подтвердить [a-f0-9]{16}/u)?.[0];
      await wait(() => expect(code(), app.sends.at(-1)?.text).toBeDefined());
      expect(app.sends.at(-1)?.text).toContain('30 дней');
      const accept = code()!;
      const saved = () =>
        app.db
          .prepare('SELECT count(*) FROM questionnaire_pictures WHERE image IS NOT NULL')
          .pluck()
          .get();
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
      if (kind === 'submitted') {
        app.at(29000);
        const next = photoAttachment(9);
        next.photo.owner_id = 41;
        app.submit('/анкета фото', 41, undefined, peer, false, undefined, [next]);
        await wait(() => expect(code()).toBeDefined());
        const replacement = code()!;
        expect(replacement).not.toBe(accept);
        app.at(32000);
        app.submit(replacement);
        await wait(() => expect(app.sends.at(-1)?.text).toContain('в анкете сохранил'));
        expect(saved()).toBe(1);
        expect(app.db.prepare('SELECT revision FROM questionnaire_pictures').pluck().get()).toBe(
          replacement.split(' ').at(-1),
        );
      }
      app.at(31 * 86400000);
      const n = app.sends.length;
      app.submit('/анкета показать @id41', 42);
      await wait(() => expect(app.sends.slice(n).some((r) => !!r.attachments?.length)).toBe(true));
      await wait(() =>
        expect(app.sends.at(-1)?.text).toContain(
          kind === 'submitted' ? 'Ирина' : 'Нет публичных ответов',
        ),
      );
      expect(app.sends.at(-1)?.text).not.toContain('Тула');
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
