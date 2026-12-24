import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { contextCapabilities } from './helpers/context';
import type { ActionPort } from '../src/contracts/actions';
import { validControls } from '../src/contracts/cabinet-controls';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { acceptVote, readPoll } from '../src/storage/chat-polls';
test.each(['owner', 'local'] as const)(
  '%s · опрос кабинета получает голоса в чате по реальной публикации и закрывается с проверкой редакции',
  async (view) => {
    const perform = vi.fn<ActionPort['perform']>(async (_scope, _action, allow) =>
      (await allow())
        ? { status: 'confirmed', messageId: '88', timestamp: Date.now(), version: 1 }
        : { status: 'rejected' },
    );
    const { controls, actor, owner, db, scope, storage, session, call, target } =
      await controlFixture({
        responseLimit: 5,
        adapter: {
          planAuthor: 'vk:-42',
          actions: { perform },
          capabilities: async ({ chatId }) => {
            const caps = contextCapabilities(chatId);
            return { ...caps, support: { ...caps.support, edit: 'supported' } };
          },
        },
      });
    const { read, save } = controls(view);
    try {
      const poll = {
        kind: 'poll',
        title: 'Когда?',
        options: ['Сегодня', 'Завтра'],
        at: null,
        publicVote: false,
      } as const;
      expect(await save({ ...poll, options: [...poll.options] }, true)).toBe('unavailable');
      expect(await save({ ...poll, options: [...poll.options], publicVote: true }, true)).toBe(
        'done',
      );
      expect(perform).toHaveBeenCalledOnce();
      const p = (await read()).polls[0]!;
      expect(p).toMatchObject({ title: 'Когда?', mine: true, closed: false, counts: [0, 0] });
      expect(readPoll(db, scope, p.id)).toMatchObject({
        author: view === 'owner' ? owner : actor,
        messageId: '88',
      });
      const vote = await storage.messages.append(scope, {
        chatId: scope.chatId,
        messageId: '89',
        replyToMessageId: '88',
        role: 'user',
        userId: 'vk:12',
        authorName: 'Тест',
        senderBot: false,
        text: '2',
        timestamp: Date.now(),
      });
      expect(
        acceptVote(db, scope, p.id, {
          userId: 'vk:12',
          index: 2,
          sequence: vote.id,
          inputId: vote.id,
          eventId: 'v1',
        }),
      ).toBeTruthy();
      const after = (await read()).polls[0]!;
      expect(after.counts).toEqual([0, 1]);
      const signature = createHash('sha256')
        .update(JSON.stringify([p.title, p.options]))
        .digest('hex');
      const results = (key = signature) =>
        call(
          view === 'owner' ? owner : actor,
          { operation: 'panel_metrics', view, ...target, polls: [{ id: p.id, signature: key }] },
          session,
        );
      expect(await results()).toEqual({
        ok: true,
        value: { history: null, votes: [{ id: p.id, closed: false, counts: [0, 1] }] },
      });
      expect(await results('b'.repeat(64))).toEqual({
        ok: true,
        value: { history: null, votes: [] },
      });
      const close = { kind: 'pollChange', id: p.id, revision: after.revision, at: null } as const;
      expect(await save(close, true)).toBe('done');
      expect(await results()).toEqual({
        ok: true,
        value: { history: null, votes: [{ id: p.id, closed: true, counts: [0, 1] }] },
      });
      expect(await save(close, true)).toBe('conflict');
    } finally {
      await storage.close();
    }
  },
);

test('из 26 открытых опросов доступен самый ранний, завершённый попадает в отдельную выдачу', async () => {
  let id = 0;
  const f = await controlFixture({
    responseLimit: 100,
    adapter: {
      planAuthor: 'vk:-42',
      actions: {
        perform: async () => ({
          status: 'confirmed',
          messageId: String(++id),
          timestamp: Date.now(),
          version: 1,
        }),
      },
      capabilities: async ({ chatId }) => {
        const caps = contextCapabilities(chatId);
        return { ...caps, support: { ...caps.support, edit: 'supported' } };
      },
    },
  });
  async function page(closed: boolean, before: number | null = null) {
    const q = {
      ...f.target,
      operation: 'local_controls',
      panel: 'polls',
      polls: { closed, before },
    } as const;
    expect(cabinetQuery(q)).toEqual(q);
    const r = await f.call(f.actor, q, f.session);
    if (!r.ok || !validControls(r.value)) throw Error('Страница недоступна');
    return r.value.polls;
  }
  try {
    expect(await page(false)).toHaveLength(0);
    for (let i = 1; i <= 26; i++) {
      expect(
        await f.save(
          {
            kind: 'poll',
            title: 'Вопрос ' + i,
            options: ['Да', 'Нет'],
            at: null,
            publicVote: true,
          },
          true,
        ),
      ).toBe('done');
    }
    const first = await page(false);
    expect(first).toHaveLength(26);
    const oldest = await page(false, first[24]!.id);
    expect(oldest).toHaveLength(1);
    expect(oldest[0]?.title).toBe('Вопрос 1');
    const question = oldest[0]!;
    expect(
      await f.save(
        { kind: 'pollChange', id: question.id, revision: question.revision, at: null },
        true,
      ),
    ).toBe('done');
    expect(await page(false)).toHaveLength(25);
    expect(await page(true)).toMatchObject([{ id: question.id, closed: true }]);
  } finally {
    await f.storage.close();
  }
});
