import { expect, test } from 'vitest';
import { readMemberCard } from '../src/app/cabinet-member-card';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { profileFixture, alice, twin, group } from './helpers/profile-fact-fixture';
import { metricsWindow } from '../src/core/chat-request-metrics';
import { memberReport } from '../src/storage/cabinet-participants';
test('поиск и фильтр работают по всему составу до пагинации, включая молчавших', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
    const page = {
      section: 'activity',
      limit: 10,
      offset: 0,
      sort: 'messages',
      direction: 'desc',
      directory: { search: 'id42', form: 'empty' },
    } as const;
    const query = {
      operation: 'members',
      view: 'owner',
      chatId: group,
      generation: scope.generation,
      period: 'today',
      ...page,
    };
    expect(cabinetQuery(query)).toEqual(query);
    expect(
      cabinetQuery({ ...query, directory: { ...page.directory, form: 'wrong' } }),
    ).toBeUndefined();
    const result = memberReport(
      f.storage,
      alice,
      scope,
      false,
      metricsWindow('today', Date.now()),
      '',
      page,
    );
    expect(result?.members.map((p) => p.user)).toEqual([twin]);
    expect(result?.forms).toEqual({ all: 2, filled: 0, empty: 2, unknown: 0 });
  } finally {
    await f.close();
  }
});

import { lifecycleBackend } from '../src/storage/lifecycle-store';
test('120 человек, тёзки и изменение итога после заполнения анкеты без публичных ответов', async () => {
  const f = await profileFixture();
  try {
    const users = Array.from({ length: 120 }, (_, i) => `vk:${1000 + i}` as const);
    const scope = await f.chat(group, users);
    const names = new Map(
      users.map((user, i) => [user, i === 1 || i === 114 ? 'Лена Орлова' : 'Участник ' + i]),
    );
    const complete = (ids: typeof users) =>
      lifecycleBackend(f.storage).transaction(scope, (db) => {
        const insert = db.prepare(
          "INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state,answers) VALUES(?,?,?,'one','test','{}','completed','[]')",
        );
        for (const user of ids) insert.run(group, scope.generation, user);
      });
    complete(users.slice(0, 73));
    const read = (form: 'all' | 'filled' | 'empty', search: string, offset = 0) =>
      memberReport(
        f.storage,
        alice,
        scope,
        false,
        metricsWindow('today', Date.now()),
        '',
        {
          section: 'activity',
          direction: 'desc',
          sort: 'messages',
          limit: 10,
          offset,
          directory: { form, search },
        },
        Date.now(),
        { names },
      );
    expect(read('all', '', 110)?.members.map((m) => m.user)).toContain(users[114]);
    const result = read('all', 'орлова');
    expect(result?.forms).toEqual({ all: 120, empty: 47, filled: 73, unknown: 0 });
    expect(result?.members.map((m) => m.user)).toEqual([users[1], users[114]]);
    expect(read('empty', 'ЛЕНА')?.members.map((m) => m.user)).toEqual([users[114]]);
    expect(read('filled', 'ЛЕНА')?.members.map((m) => m.user)).toEqual([users[1]]);
    expect(read('all', 'нет такого')?.totalMembers).toBe(0);
    const author = users[114]!;
    const card = () =>
      readMemberCard(
        f.storage,
        alice,
        {
          operation: 'member_card',
          chatId: group,
          generation: scope.generation,
          user: author,
          view: 'owner',
          period: 'month',
          offset: 0,
        },
        true,
        Date.now(),
      );
    complete([users[73]!]);
    lifecycleBackend(f.storage).transaction(scope, (db) => {
      db.prepare("UPDATE chat_participants SET status='unknown' WHERE chat_id=? AND user_id=?").run(
        group,
        users[119],
      );
    });
    expect(read('all', '')?.forms).toEqual({ all: 120, empty: 45, filled: 74, unknown: 1 });
    expect(read('empty', '')?.totalMembers).toBe(45);
    expect(card()?.profile.status).toBe('empty');
    complete([author]);
    expect(read('all', '')?.forms).toEqual({ all: 120, empty: 44, filled: 75, unknown: 1 });
    expect(read('empty', 'орлова')?.totalMembers).toBe(0);
    expect(read('filled', 'орлова')?.members.map((p) => p.user)).toEqual([users[1], author]);
    expect(card()?.profile).toMatchObject({ status: 'filled', pairs: [] });
  } finally {
    await f.close();
  }
});
