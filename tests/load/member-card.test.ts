import { openRequest } from '../../src/core/message-router/chat-polls';
import { acceptVote, reservePoll, settlePoll } from '../../src/storage/chat-polls';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { expect, test } from 'vitest';
import { profileFixture, alice, group } from '../helpers/profile-fact-fixture';
import { recordQueueLoad, summarizeDurations } from '../helpers/queue-load-fixture';
import { cabinetReports } from '../../src/app/cabinet-reports';
import { readMemberCard, readCard } from '../../src/app/cabinet-member-card';
import { memberReport, cabinetSnapshot } from '../../src/storage/cabinet-participants';
import { metricsWindow } from '../../src/core/chat-request-metrics';
test('2000 участников, новые сообщения, фильтр и годовая карточка во время записи', async () => {
  const f = await profileFixture();
  try {
    const users = Array.from({ length: 2000 }, (_, i) => `vk:${1000 + i}` as const);
    const scope = await f.chat(group, users);
    const target = users.at(-1)!;
    const now = Date.now();
    const times: number[] = [];
    const bot = cabinetReports({ storage: f.storage, clock: () => now });
    const overview: number[] = [];
    const previous: number[] = [];
    const directory: number[] = [];
    const today = metricsWindow('today', now);
    const week = metricsWindow('week', now);
    function readEntry(current: boolean) {
      const start = performance.now();
      const messages = memberReport(
        f.storage,
        alice,
        scope,
        false,
        current ? today : week,
        '',
        { section: 'messages' },
        now,
      );
      const other = current
        ? bot(scope, 'today')
        : memberReport(f.storage, alice, scope, false, today, '', { section: 'movements' }, now);
      const beforeList = performance.now();
      const roster = memberReport(
        f.storage,
        alice,
        scope,
        false,
        today,
        '',
        {
          section: 'activity',
          direction: 'desc',
          sort: 'messages',
          limit: 10,
          offset: 0,
          directory: { form: 'all', search: '' },
        },
        now,
      );
      const end = performance.now();
      (current ? overview : previous).push(end - start);
      directory.push(end - beforeList);
      expect(messages?.messageTimeline).toBeDefined();
      expect(other).toBeDefined();
      expect(roster?.members).toHaveLength(10);
      expect(roster?.forms?.all).toBe(users.length);
    }
    let maxBytes = 0;
    for (let i = 0; i < 12; i++) {
      await Promise.all([
        f.message(scope, target, 't' + i, now - 100 + i),
        f.message(scope, users[i]!, 'o' + i, now - 100 + i),
      ]);
      // Чередуем порядок для обеих точек входа на одних данных.
      readEntry(i % 2 === 0);
      readEntry(i % 2 !== 0);
      const clock = performance.now();
      const list = memberReport(
        f.storage,
        alice,
        scope,
        false,
        metricsWindow('year', now),
        '',
        {
          section: 'activity',
          direction: 'desc',
          sort: 'messages',
          limit: 10,
          offset: 0,
          directory: { form: 'empty', search: 'id2999' },
        },
        now,
      );
      const card = readMemberCard(
        f.storage,
        alice,
        {
          operation: 'member_card',
          chatId: group,
          generation: scope.generation,
          user: target,
          view: 'owner',
          period: 'year',
          offset: 0,
        },
        true,
        now,
      );
      times.push(performance.now() - clock);
      expect(list?.forms?.all).toBe(2000);
      expect(list?.members.map((p) => p.user)).toEqual([target]);
      expect(card?.activity.messages).toBe(i + 1);
      expect(card?.gallery.items.length).toBeLessThanOrEqual(12);
      const json = JSON.stringify(card);
      expect(json).not.toContain('base64');
      maxBytes = Math.max(maxBytes, Buffer.byteLength(json));
    }
    expect(maxBytes).toBeLessThan(512 * 1024);
    await recordQueueLoad({
      name: 'member-card',
      members: users.length,
      maxBytes,
      directory: summarizeDurations(directory),
      previous: summarizeDurations(previous),
      overview: summarizeDurations(overview),
      ...summarizeDurations(times),
    });
  } finally {
    await f.close();
  }
});

test.each([120, 2000])('сверка без повторной выдачи анкеты при %i участниках', async (size) => {
  const f = await profileFixture();
  try {
    const users = Array.from(
      { length: size },
      (_, i) => ('vk:' + String(1000 + i)) as import('../../src/contracts/identifiers').UserId,
    );
    const scope = await f.chat(group, users);
    const user = users.at(-1)!;
    const at = Date.now();
    const base = {
      chatId: group,
      generation: scope.generation,
      view: 'owner',
      user,
      period: 'year',
      offset: 0,
    } as const;
    const watch = {
      chatId: group,
      generation: scope.generation,
      view: 'owner',
      operation: 'watch',
    } as const;
    const life = lifecycleBackend(f.storage);
    const author = users[0]!;
    const poll = { title: 'Когда?', options: ['Утром', 'Вечером'], deadline: null, buttons: true };
    const id = await f.message(scope, author, '1', at - 200, false, poll.title);
    const request = openRequest(scope, id, author, '1', poll);
    life.transaction(scope, (db) => {
      expect(reservePoll(db, scope, id, poll, { request }, at)).toBe(true);
    });
    await f.storage.messages.append(scope, {
      chatId: group,
      userId: 'vk:bot',
      role: 'assistant',
      messageId: '2',
      replyToMessageId: '1',
      text: request.text!,
      authorName: 'Пенёк',
      timestamp: at - 150,
    });
    life.transaction(scope, (db) => {
      expect(
        settlePoll(db, scope, id, request, { status: 'confirmed', messageId: '2', version: 1 }, at),
      ).toBe(true);
    });
    const series = new Map<string, { latency: number[]; bytes: number }>();
    function measure<T>(key: string, read: () => T) {
      const entry = series.get(key) ?? { latency: [] as number[], bytes: 0 };
      const start = performance.now();
      const value = read();
      entry.latency.push(performance.now() - start);
      entry.bytes = Math.max(entry.bytes, Buffer.byteLength(JSON.stringify(value)));
      series.set(key, entry);
      return value;
    }
    for (let i = 0; i < 12; i++) {
      const baseline = measure('idle', () =>
        cabinetSnapshot(f.storage, alice, { ...watch, topic: 'members' }, () => true, at),
      );
      await f.message(scope, user, 'load' + i, at - 100 + i);
      const changed = measure('changed', () =>
        cabinetSnapshot(f.storage, alice, { ...watch, topic: 'members' }, () => true, at),
      );
      expect(changed?.changes.profile).toBe(baseline?.changes.profile);
      expect(changed?.changes.participants).not.toBe(baseline?.changes.participants);
      measure('legacy', () => cabinetSnapshot(f.storage, alice, watch, () => true, at));
      const list = measure('filtered', () =>
        memberReport(
          f.storage,
          alice,
          scope,
          false,
          metricsWindow('year', at),
          '',
          {
            section: 'activity',
            direction: 'desc',
            sort: 'messages',
            limit: 10,
            offset: 0,
            directory: { form: 'empty', search: 'id' + user.slice(3) },
          },
          at,
        ),
      );
      expect(list?.members.map((row) => row.user)).toEqual([user]);
      const votes = () =>
        cabinetSnapshot(f.storage, alice, { ...watch, topic: 'polls' }, () => true, at);
      const prior = measure('poll_idle', votes);
      life.transaction(scope, (db) => {
        const vote = { userId: users[i]!, index: 1, sequence: i + 1, eventId: 'vote-' + i };
        expect(acceptVote(db, scope, id, vote, at)).toBe(true);
      });
      const updated = measure('poll_changed', votes);
      expect(updated?.changes.polls).not.toBe(prior?.changes.polls);
      expect(updated?.changes.settings).toBe(prior?.changes.settings);
      const card = measure('member_card', () =>
        readMemberCard(f.storage, alice, { ...base, operation: 'member_card' }, true, at),
      );
      expect(card?.activity.messages).toBe(i + 1);
      for (const operation of ['member_check', 'member_stats'] as const) {
        const value = measure(operation, () =>
          readCard(f.storage, alice, { ...base, operation }, true, at),
        );
        expect(value).not.toBeNull();
        expect(value).not.toHaveProperty('profile');
        expect(value).not.toHaveProperty('gallery');
      }
    }
    const plan = life.transaction(scope, (db) => ({
      participant: db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT role FROM chat_participants WHERE chat_id=? AND user_id=?',
        )
        .all(group, user),
      polls: db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT question_id,revision,state FROM chat_polls WHERE chat_id=? AND generation=? AND state='open' ORDER BY question_id",
        )
        .all(group, scope.generation),
    }));
    await recordQueueLoad({
      name: 'cabinet-refresh',
      members: size,
      plan,
      operations: Object.fromEntries(
        [...series].map(([key, { latency, bytes }]) => [
          key,
          { count: latency.length, bytes, ...summarizeDurations(latency) },
        ]),
      ),
    });
  } finally {
    await f.close();
  }
});
