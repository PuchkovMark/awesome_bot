import sharp from 'sharp';
import { expect, test } from 'vitest';
import { questionnaireQuestions } from '../src/core/questionnaires/legacy-template';
import { questionnairePictureStore } from '../src/storage/questionnaire-picture';
import { questionnaireViewStore } from '../src/storage/questionnaire-view-store';
import { questionnaireProgressStore } from '../src/storage/questionnaire-progress-store';
import { editQuestionnaireAnswer } from '../src/storage/profile-fact-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { alice, group, profileFixture, twin } from './helpers/profile-fact-fixture';
import { readMemberCard } from '../src/app/cabinet-member-card';
import { readMemberImage } from '../src/app/cabinet-member-image';

test('правка после выбора фотографии требует нового подтверждения, уже выбранное фото остаётся', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
    f.deliver(scope);
    const template = {
      ref: { chatId: scope.chatId, generation: scope.generation, key: 'city', revision: 1 },
      questions: questionnaireQuestions(['Город?']),
    };
    const progress = questionnaireProgressStore(f.storage);
    const actor = progress.participant(scope, alice);
    const { attempt, presentation } = actor.open(100, () => template)!;
    actor.takePresentation(100);
    actor.shown(presentation, 100);
    const id = await f.message(scope, alice, '200', 110, false, 'Уфа');
    expect(actor.accept(attempt, id, 110)).toBe(true);
    expect(progress.finish(scope, id, 120, { '1': 'Уфа' }, () => true)).toBe(true);
    const target = { scope, user: alice } as const;
    const pictures = questionnairePictureStore(f.storage);
    const views = questionnaireViewStore(f.storage);
    const read = () => views.read(scope, scope, twin, alice, Date.now());
    const jpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'purple' } })
      .jpeg()
      .toBuffer();
    const first = pictures.offer(target, { reference: '41:1' }, '201', 130, 130)!;
    expect(pictures.commit(target, first, jpeg, 135)).toBe('saved');
    const initial = read()!;
    expect(initial.picture).toBe(first);
    const pending = pictures.offer(target, { reference: '41:2' }, '202', 140, 140)!;
    expect(pictures.pending(target, pending, 141)).toBeDefined();
    lifecycleBackend(f.storage).transaction(scope, (db) => {
      expect(
        editQuestionnaireAnswer(
          db,
          scope,
          alice,
          attempt,
          template,
          1,
          'Пермь',
          { scope, at: 150, messageId: '203' },
          150,
        ),
      ).toBe(true);
    });
    expect(views.load(scope, scope, twin, alice, initial.signature, 160)).toBeUndefined();
    expect(pictures.commit(target, pending, jpeg, 160)).toBeUndefined();
    expect(read()).toMatchObject({
      picture: first,
      pairs: [{ question: 'Город?', answer: 'Пермь' }],
    });
    const replacement = pictures.offer(target, { reference: '41:2' }, '204', 170, 170)!;
    expect(pictures.commit(target, replacement, jpeg, 180)).toBe('saved');
    const query = {
      view: 'owner',
      user: alice,
      chatId: scope.chatId,
      generation: scope.generation,
      period: 'today',
    } as const;
    const card = readMemberCard(
      f.storage,
      twin,
      { ...query, operation: 'member_card', offset: 0 },
      true,
      Date.now(),
    )!;
    expect(card.profile.picture).toBe(replacement);
    expect(card.profile.pairs).toEqual(read()?.pairs);
    const image = (code: string) =>
      readMemberImage(
        f.storage,
        twin,
        { ...query, operation: 'member_image', key: 'profile-' + code, preview: true },
        () => true,
        Date.now,
      );
    expect(await image(first)).toBeUndefined();
    expect(await image(replacement)).toBeDefined();
  } finally {
    await f.close();
  }
});
