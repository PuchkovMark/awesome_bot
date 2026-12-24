import { scopeFor } from './helpers/connection-scope';
import { expect, test } from 'vitest';
import sharp from 'sharp';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { questionnairePictureStore } from '../src/storage/questionnaire-picture';
import { prepareQuestionnairePicture } from '../src/images/questionnaire-picture';
import { alice, profileFixture, neighbor, twin } from './helpers/profile-fact-fixture';

test('одно фото анкеты, привязка к попытке, истечение выбора, замена и удаление с отзывом согласия', async () => {
  const f = await profileFixture();
  try {
    let first = await f.chat();
    const second = await f.chat(neighbor);
    for (const scope of [first, second]) {
      lifecycleBackend(f.storage).transaction(scope, (db) => {
        for (const user of [alice, twin])
          db.prepare(
            "INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state,answers) VALUES(?,?,?,'one','test','{}','active','[]')",
          ).run(scope.chatId, scope.generation, user);
      });
    }
    let subject = { scope: first, user: alice } as const;
    const state = () =>
      lifecycleBackend(f.storage).transaction(first, (db) =>
        db
          .prepare(
            'SELECT image,answers FROM questionnaire_pictures JOIN questionnaire_progress USING(chat_id,generation,user_id,attempt)',
          )
          .get(),
      );
    let store = questionnairePictureStore(f.storage);
    const input = await sharp({
      create: { width: 80, height: 90, channels: 3, background: 'orange' },
    })
      .withMetadata()
      .png()
      .toBuffer();
    const bytes = await prepareQuestionnairePicture({
      mediaType: 'image/png',
      base64: input.toString('base64'),
    });
    expect(bytes).toBeDefined();
    expect((await sharp(bytes!).metadata()).exif).toBeUndefined();
    expect(
      await prepareQuestionnairePicture({
        mediaType: 'image/jpeg',
        base64: input.toString('base64'),
      }),
    ).toBeUndefined();
    expect(
      await prepareQuestionnairePicture({
        mediaType: 'image/png',
        base64: input.subarray(0, 43).toString('base64'),
      }),
    ).toBeUndefined();
    const offer = (number: number) =>
      store.offer(
        subject,
        { reference: '41:' + number },
        String(number),
        100 + number,
        100 + number,
      )!;
    const old = offer(1),
      selected = offer(2);
    expect(selected).toBeTruthy();
    expect(store.commit(subject, old, bytes, 103)).toBeUndefined();
    expect(store.commit({ ...subject, user: twin }, selected, bytes, 103)).toBeUndefined();
    expect(store.commit({ ...subject, scope: second }, selected, bytes, 103)).toBeUndefined();
    await f.reopen();
    first = scopeFor(f.storage, first.chatId);
    subject = { scope: first, user: alice };
    store = questionnairePictureStore(f.storage);
    expect(offer(2)).toBeUndefined();
    expect(store.pending(subject, selected, 103)).toMatchObject({
      photo_ref: '41:2',
      expires_at: 900102,
    });
    expect(store.commit(subject, selected, bytes, 103)).toBe('saved');
    expect(state()).toEqual({ image: bytes, answers: '[]' });
    await f.reopen();
    first = scopeFor(f.storage, first.chatId);
    subject = { scope: first, user: alice };
    store = questionnairePictureStore(f.storage);
    expect(store.commit(subject, selected, bytes, 106)).toBe('duplicate');
    expect(store.current(subject, selected, 32 * 86400000)).toBe(true);
    const expired = offer(3);
    expect(store.commit(subject, expired, bytes, 900103)).toBeUndefined();
    const failed = offer(4);
    expect(store.commit(subject, failed, undefined, 105)).toBeUndefined();
    expect(state()).toEqual({ image: bytes, answers: '[]' });
    const modified = offer(5);
    lifecycleBackend(f.storage).transaction(first, (db) =>
      db
        .prepare(
          "UPDATE questionnaire_progress SET state='completed' WHERE chat_id=? AND user_id=?",
        )
        .run(first.chatId, alice),
    );
    expect(store.commit(subject, modified, bytes, 106)).toBeUndefined();
    const other = offer(6);
    expect(store.commit(subject, other, bytes, 107)).toBe('saved');
    expect(store.current(subject, selected, 108)).toBe(false);
    const removal = store.offer(subject, { remove: true }, '7', 108, 108)!;
    expect(store.commit(subject, removal, undefined, 109)).toBe('removed');
    expect(state()).toEqual({ image: null, answers: '[]' });
    expect(store.commit(subject, offer(8), bytes, 110)).toBe('saved');
    const pending = offer(9);
    lifecycleBackend(f.storage).transaction(first, (db) =>
      db
        .prepare(
          'INSERT INTO personal_profile_choices(chat_id,generation,user_id,disabled_at) VALUES(?,?,?,111)',
        )
        .run(first.chatId, first.generation, alice),
    );
    expect(store.commit(subject, pending, bytes, 112)).toBeUndefined();
    expect(state()).toBeUndefined();
  } finally {
    await f.close();
  }
}, 60000);
