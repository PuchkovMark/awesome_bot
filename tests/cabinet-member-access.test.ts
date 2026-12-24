import { expect, test } from 'vitest';
import { profileFixture, set, alice, twin, admin, group } from './helpers/profile-fact-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { memberProfile } from '../src/storage/member-profile';

test('пустая анкета не требует уведомления, местный режим проверяет состав', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
    const read = (actor: typeof alice | typeof admin, owner: boolean) =>
      lifecycleBackend(f.storage).transaction(scope, (db) =>
        memberProfile(db, scope, actor, twin, owner, 120),
      );
    expect(read(alice, false)).toMatchObject({ status: 'empty', since: 0 });
    expect(read(admin, false)).toBeNull();
    expect(read(admin, true)).toMatchObject({ since: 0, pairs: [], restricted: false });
  } finally {
    await f.close();
  }
});

import { profileCommandStore } from '../src/storage/profile-command-store';
test('исправление поля сохраняет связь с готовой анкетой, скрытие закрывает все его прежние значения', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
    const direct = await f.chat(alice, [alice]);
    const source = await f.message(scope, alice, '230', 20);
    await f.change(scope, alice, alice, source, set('city', 'Пермь'));
    const read = () =>
      lifecycleBackend(f.storage).transaction(scope, (db) =>
        memberProfile(db, scope, twin, alice, false, 500),
      );
    expect(read()?.status).toBe('empty');
    lifecycleBackend(f.storage).transaction(scope, (db) =>
      db
        .prepare(
          "INSERT INTO submitted_questionnaire_fields SELECT id FROM profile_facts WHERE field_key='city'",
        )
        .run(),
    );
    expect(read()?.pairs).toEqual([{ question: 'Город', answer: 'Пермь' }]);
    const outside = () =>
      lifecycleBackend(f.storage).transaction(scope, (db) =>
        memberProfile(db, scope, admin, alice, true, 500),
      );
    expect(outside()?.pairs).toEqual(read()?.pairs);
    lifecycleBackend(f.storage).transaction(scope, (db) =>
      db.exec(
        "INSERT INTO legacy_member_fields SELECT id FROM profile_facts WHERE field_key='city'",
      ),
    );
    expect(outside()).toMatchObject({ restricted: true, pairs: [] });
    expect(read()?.pairs).toEqual([{ question: 'Город', answer: 'Пермь' }]);
    const store = profileCommandStore(f.storage);
    for (const [at, change] of [
      [100, { kind: 'correct', value: 'Казань' }],
      [200, { kind: 'hide' }],
    ] as const) {
      const list = store.open(
        alice,
        direct,
        scope,
        { scope: direct, messageId: String(at), at },
        at,
      )!;
      const [part] = store.parts(list, [{ first: 1, last: 1 }], at)!;
      expect(store.confirm(list, 1, part!.sendId, String(at + 1), at)).toBe(true);
      expect(
        await f.storage.authorization.transaction(direct, (tx) =>
          tx.editOwnProfile(
            alice,
            { messageId: String(at + 2), replyId: String(at + 1), position: 1, at, change },
            at,
          ),
        ),
      ).toBe('applied');
      expect(outside()?.pairs).toEqual(read()?.pairs);
      expect(read()).toMatchObject({
        status: 'filled',
        pairs: at === 100 ? [{ question: 'Город', answer: 'Казань' }] : [],
      });
    }
  } finally {
    await f.close();
  }
});
