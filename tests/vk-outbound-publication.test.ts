import { existingWording } from './helpers/persona-replies';
import { trackUpdate } from './helpers/track-update';
import { describe, expect, it, vi } from 'vitest';
import { createVkChannel } from '../src/channels/index';
import { createVkApi, createVkApiCall } from '../src/channels/vk/api';
import type { VkApiCall } from '../src/channels/vk/api';
import type { VkPollTransport } from '../src/channels/vk/long-poll';
import { createVkRateLimiter } from '../src/channels/vk/rate-limit';
import type { ChatId, UserId } from '../src/contracts/index';
import {
  createAgentLoopQueue,
  createLifecycleService,
  createMessageRouter,
  createPublicationService,
} from '../src/core/index';
import { openStorage } from '../src/storage/index';
import { flushQueue } from './helpers/chat-queue';

const groupId = 314;
const owner = 'vk:73';
const peer = 2_000_000_004;
const other = peer + 1;
const chat: ChatId = `vk:${peer}`;
const otherChat: ChatId = `vk:${other}`;
const date = 1_700_000_000;
const longAnswer = '🙂'.repeat(1000);
const usage = { input: 0, output: 0 };

function transportFixture() {
  let listener: Parameters<VkPollTransport['run']>[0];
  const ready = Promise.withResolvers<void>();
  const transport: VkPollTransport = {
    async run(current, signal) {
      listener = current;
      await listener.onGap('startup');
      ready.resolve();
      if (!signal.aborted)
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
    },
  };
  return {
    transport,
    ready: ready.promise,
    update(events: readonly unknown[]) {
      trackUpdate(listener.onUpdates(events));
    },
  };
}

async function fixture(
  options: {
    readonly sendError?: number;
    readonly replyUnavailable?: boolean;
    readonly parent?: 'missing' | 'temporary' | 'other' | 'unlinked' | 'unavailable';
    readonly empty?: boolean;
    readonly beforePublication?: () => Promise<void>;
    readonly beforeFirstConfirmation?: () => Promise<void>;
    readonly retryWait?: () => Promise<void>;
    readonly beforeModel?: () => Promise<void>;
    readonly answer?: string;
    readonly plan?: boolean;
    readonly authorLabels?: readonly string[];
  } = {},
) {
  const storage = await openStorage(':memory:');
  const life = createLifecycleService({
    storage,
    ownerId: owner,
    source: {
      async observe() {
        return { confidence: 'confirmed', bot: 'present' };
      },
    },
  });
  await life.verify(chat);
  await life.verify(otherChat);
  const controller = new AbortController();
  const { transport, ready, update } = transportFixture();
  const rows = new Map<number, Map<number, Record<string, unknown>>>();
  let now = 0;
  let blockNext = false;
  const startedAt: number[] = [];
  let firstRead = true;
  const factory = createVkRateLimiter({
    now: () => now,
    async wait(ms) {
      now += ms;
      if (blockNext && options.beforePublication) {
        blockNext = false;
        await options.beforePublication();
      }
    },
  });
  const attempt = vi.fn(
    async (method: Parameters<VkApiCall>[0], args: Parameters<VkApiCall>[1]) => {
      startedAt.push(now);
      if (method === 'users.get')
        return { response: [{ id: 73, first_name: 'Тест', last_name: '' }] };
      if (method === 'messages.getConversationMembers') return { response: { items: [] } };
      if (method === 'messages.setActivity')
        return { error: { error_code: 10, error_msg: 'private' } };
      if (method === 'messages.getConversationsById')
        return {
          response: {
            items: [
              {
                peer: { id: Number(args.peer_ids) },
                can_write: { allowed: true },
                chat_settings: { state: 'in' },
              },
            ],
          },
        };
      const target = Number(args.peer_ids ?? args.peer_id);
      const list = rows.get(target)!;
      if (method === 'messages.getByConversationMessageId') {
        const id = Number(args.conversation_message_ids);
        if (id === 7 && options.parent === 'temporary' && firstRead) {
          firstRead = false;
          return { error: { error_code: 6 } };
        }
        if (id === 7 && options.parent === 'missing') return { response: { items: [] } };
        if (id === 7 && options.parent === 'other')
          return { response: { items: [{ ...list.get(id), from_id: 99 }] } };
        if ((options.replyUnavailable || options.parent === 'unavailable') && id === 7)
          return { error: { error_code: 917 } };
        if (id === 7 && target === peer) blockNext = true;
        if (id === 8 && target === peer) {
          await options.beforeFirstConfirmation?.();
        }
        return { response: { items: [list.get(id)].filter(Boolean) } };
      }
      if (method !== 'messages.send') throw new Error('Unexpected virtual VK request');
      if (options.sendError)
        return { error: { error_code: options.sendError, error_msg: 'private' } };
      const id = Math.max(...list.keys()) + 1;
      list.set(id, {
        peer_id: target,
        conversation_message_id: id,
        from_id: -groupId,
        date: date + id,
        text: args.message,
        ...(args.forward && options.parent !== 'unlinked' ? { reply_message: list.get(7) } : {}),
      });
      return { response: [{ peer_id: target, conversation_message_id: id, message_id: 0 }] };
    },
  );
  const api = createVkApi(groupId, createVkApiCall(attempt, factory));
  const channel = createVkChannel(
    {
      groupId,
      token: 'synthetic',
      signal: controller.signal,
      lifecycle: life,
      chats: storage.chats,
    },
    {
      api,
      transport,
      wait: options.retryWait ?? (async () => undefined),
      ...(options.plan && {
        supportsPlan: () => true,
        actions: {
          perform: async () => ({ status: 'confirmed' as const, messageId: '8', version: 1 }),
        },
      }),
    },
  );
  const publication = createPublicationService({
    personaReplies: existingWording,
    storage,
    port: channel.publicationPort,
  });
  const queue = createAgentLoopQueue({
    storage,
    tracing: { messageRetentionDays: 30 },
    modelName: 'synthetic-model',
    prepare: async () => ({
      kind: 'ready',
      ...(options.authorLabels ? { authorLabels: options.authorLabels } : {}),
      input: {
        system: '',
        messages: [{ role: 'user', text: 'Тестовый вопрос' }],
        maxOutputTokens: 500,
        sessionId: 'synthetic',
      },
    }),
    client: {
      async complete() {
        await options.beforeModel?.();
        return options.empty
          ? { kind: 'empty', usage }
          : { kind: 'complete', text: options.answer ?? longAnswer, usage };
      },
    },
    onSettled: publication.onSettled,
  });
  const router = createMessageRouter({ storage, queue, onQueueFull: publication.queueFull });
  const pending = channel.startRouted(router);
  await ready;
  const decide = (target: ChatId, policy: 'continue' | 'new' = 'continue') =>
    life.decide(life.owner(target, owner), policy);
  const scopes = [decide(chat), decide(otherChat)] as const;
  await queue.start();

  return {
    channel,
    rows,
    storage,
    life,
    publication,
    scopes,
    startedAt,
    decide,
    submit(...peers: number[]) {
      update(
        peers.map((target) => {
          const message = {
            peer_id: target,
            from_id: 73,
            conversation_message_id: 7,
            out: 0,
            date,
            text: '[club314|Бот] Тест',
          };
          rows.set(target, new Map([[7, message]]));
          return { type: 'message_new', group_id: groupId, object: { message } };
        }),
      );
    },
    membership(memberId: number, type = 'chat_invite_user') {
      update([
        {
          type: 'message_new',
          group_id: groupId,
          object: {
            message: {
              peer_id: peer,
              from_id: 73,
              conversation_message_id: 100,
              date,
              action: { type, member_id: memberId },
            },
          },
        },
      ]);
    },
    sends: () => attempt.mock.calls.filter(([method]) => method === 'messages.send'),
    async close() {
      controller.abort();
      try {
        await pending;
      } finally {
        await queue.stop();
        await storage.close();
      }
    },
  };
}

describe('публикация VK через очередь и журнал', () => {
  it('для плана берёт время исходной публикации VK и не принимает чужую квитанцию', async () => {
    const f = await fixture({ plan: true });
    try {
      const plan = {
        peer_id: peer,
        conversation_message_id: 8,
        from_id: -groupId,
        date,
        text: 'Смета · 0 из 4',
        reply_message: { conversation_message_id: 7, from_id: 73 },
      };
      const perform = () =>
        f.channel.actions.perform(
          f.scopes[0],
          {
            id: 'plan:123:1',
            kind: 'publish',
            purpose: 'plan',
            userId: owner,
            text: plan.text,
            target: '7',
          },
          () => true,
        );
      f.rows.set(peer, new Map([[8, plan]]));
      expect(await perform()).toMatchObject({ status: 'confirmed', timestamp: date * 1000 });
      for (const patch of [
        { date: 0 },
        { from_id: 73 },
        { text: 'другая версия' },
        { reply_message: { conversation_message_id: 9 } },
        { deleted: 1 },
      ]) {
        f.rows.get(peer)!.set(8, { ...plan, ...patch });
        expect(await perform()).toEqual({ status: 'unknown' });
      }
      expect(f.sends()).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it('метка в конце длинного ответа останавливает отправку в VK', async () => {
    const f = await fixture({ answer: longAnswer + ' Автор — «U1».', authorLabels: ['u1'] });
    try {
      f.submit(peer);
      await vi.waitFor(async () =>
        expect((await f.storage.traces.get(f.scopes[0], 1))?.payload.publication).toMatchObject({
          status: 'suppressed',
          reason: 'author_label_disclosure',
        }),
      );
      expect(f.sends()).toHaveLength(0);
      expect(await f.storage.messages.list(f.scopes[0], { limit: 5 })).toMatchObject([
        { role: 'user' },
      ]);
    } finally {
      await f.close();
    }
  });
  it('проводит два чата с одинаковым ID источника через штатный роутер и общий лимитер', async () => {
    const f = await fixture();
    try {
      await f.storage.chats.create(f.scopes[0], {
        enabled: true,
        responseMode: 'normal',
        createdAt: 0,
      });
      expect((await f.channel.capabilities({ chatId: chat })).support).toMatchObject({
        send: 'supported',
        typing: 'unknown',
      });
      await f.channel.sendTyping(chat);
      expect(f.channel.stats().typingFailed).toBe(1);
      f.submit(peer, other);
      for (const scope of f.scopes) {
        const confirm = await vi.waitFor(async () => {
          const log = await f.storage.messages.list(scope, { limit: 10 });
          expect(log).toHaveLength(2);
          return log.filter((row) => row.role === 'assistant');
        });
        expect(confirm.map((row) => row.text).join('')).toBe(longAnswer);
        expect(confirm.map((row) => row.chatId)).toEqual([scope.chatId]);
        expect(confirm[0]).toMatchObject({
          messageId: '8',
          replyToMessageId: '7',
          timestamp: (date + 8) * 1000,
        });
      }
      expect(f.sends()).toHaveLength(2);
      expect(f.startedAt.every((time, i, times) => i === 0 || time - times[i - 1]! >= 50)).toBe(
        true,
      );
    } finally {
      await f.close();
    }
  });

  it('подтверждает возможность служебных событий после наблюдения в той же области', async () => {
    const f = await fixture();
    try {
      await f.storage.chats.create(f.scopes[0], {
        enabled: false,
        responseMode: 'normal',
        createdAt: 0,
      });
      expect((await f.channel.capabilities({ chatId: chat })).support.membershipEvents).toBe(
        'unknown',
      );
      f.membership(84);
      expect((await f.channel.capabilities({ chatId: chat })).support).toMatchObject({
        membershipEvents: 'supported',
        send: 'unknown',
      });
      expect((await f.channel.capabilities({ chatId: otherChat })).support.membershipEvents).toBe(
        'unknown',
      );
      expect((await f.channel.capabilities({ chatId: 'vk:73' })).support.membershipEvents).toBe(
        'unsupported',
      );
      await f.life.verify(chat, 'observation_lost');
      f.decide(chat);
      expect((await f.channel.capabilities({ chatId: chat })).support.membershipEvents).toBe(
        'unknown',
      );
    } finally {
      await f.close();
    }
  });

  it('не пишет ответ без квитанции и не повторяет отправку после неизвестного исхода', async () => {
    const f = await fixture({ sendError: 10 });
    try {
      f.submit(peer);
      await vi.waitFor(async () =>
        expect((await f.storage.traces.get(f.scopes[0], 1))?.payload.publication).toMatchObject({
          status: 'unknown',
          reason: 'publication_failed',
        }),
      );
      expect(await f.storage.messages.list(f.scopes[0], { limit: 10 })).toHaveLength(1);
      expect(f.sends()).toHaveLength(1);
      expect(f.publication.stats().partial_delivery).toBe(0);
    } finally {
      await f.close();
    }
  });

  it('быстрое выключение и включение останавливает старый ответ в лимитере VK', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = await fixture({
      beforePublication() {
        entered.resolve();
        return release.promise;
      },
    });
    try {
      const scope = f.scopes[0];
      f.submit(peer);
      await entered.promise;
      await f.storage.chats.update(scope, { enabled: false });
      await f.storage.chats.update(scope, { enabled: true });
      release.resolve();
      await vi.waitFor(async () => {
        const status = (await f.storage.traces.get(scope, 1))?.payload.publication.status;
        expect(['suppressed', 'failed']).toContain(status);
      });
      expect(f.sends()).toHaveLength(0);
      expect(
        (await f.storage.messages.list(scope, { limit: 10 })).map((row) => row.messageId),
      ).toEqual(['7']);
    } finally {
      release.resolve();
      await f.close();
    }
  });

  it('не повторяет отправку при сбое сохранения подтверждённой записи', async () => {
    const f = await fixture();
    try {
      await f.storage.messages.append(f.scopes[0], {
        chatId: chat,
        messageId: '8',
        userId: 'vk:-314',
        authorName: '',
        timestamp: 0,
        role: 'assistant',
        text: 'Другая запись',
      });
      f.submit(peer);
      await vi.waitFor(() => expect(f.publication.stats().journal_failed).toBe(1));
      const rows = await f.storage.messages.list(f.scopes[0], { limit: 10 });
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.messageId === '8')?.text).toBe('Другая запись');
      expect(f.sends()).toHaveLength(1);
      expect((await f.storage.traces.get(f.scopes[0], 1))?.payload.publication).toMatchObject({
        status: 'unknown',
        reason: 'journal_failed',
      });
    } finally {
      await f.close();
    }
  });

  it.each(['continue', 'new'] as const)(
    'останавливается в лимитере при сигнале VK и решении %s во время отправки',
    async (policy) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const f = await fixture({
        beforePublication() {
          entered.resolve();
          return release.promise;
        },
      });
      try {
        f.submit(peer);
        await entered.promise;
        expect(
          (await f.storage.messages.list(f.scopes[0], { limit: 10 })).map((row) => row.messageId),
        ).toEqual(['7']);
        f.membership(-groupId, 'chat_kick_user');
        expect(() => f.life.current(chat)).toThrow('uncertain_connection');
        const latest = f.decide(chat, policy);
        release.resolve();
        await flushQueue();
        expect(f.publication.stats().partial_delivery).toBe(0);
        expect(f.sends()).toHaveLength(0);
        expect(
          (await f.storage.messages.list(latest, { limit: 10 })).map((row) => row.messageId),
        ).toEqual(policy === 'continue' ? ['7'] : []);
      } finally {
        release.resolve();
        await f.close();
      }
    },
  );

  it('при выключении во время паузы перед повтором прекращает отправку', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = await fixture({
      sendError: 6,
      retryWait() {
        entered.resolve();
        return release.promise;
      },
    });
    try {
      f.submit(peer);
      await entered.promise;
      await f.storage.chats.update(f.scopes[0], { enabled: false });
      release.resolve();
      await flushQueue();
      expect(f.publication.stats().partial_delivery).toBe(0);
      expect(f.sends()).toHaveLength(1);
      expect(await f.storage.messages.list(f.scopes[0], { limit: 10 })).toHaveLength(1);
    } finally {
      release.resolve();
      await f.close();
    }
  });

  it('не пишет ответ, подтверждение которого пришло после паузы и продолжения', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = await fixture({
      beforeFirstConfirmation() {
        entered.resolve();
        return release.promise;
      },
    });
    try {
      f.submit(peer);
      await entered.promise;
      await f.life.verify(chat, 'observation_lost');
      const current = f.decide(chat);
      release.resolve();
      await vi.waitFor(() => expect(f.publication.stats().publication_failed).toBe(1));
      expect(f.sends()).toHaveLength(1);
      expect(
        (await f.storage.messages.list(current, { limit: 10 })).map((row) => row.messageId),
      ).toEqual(['7']);
    } finally {
      release.resolve();
      await f.close();
    }
  });

  it('отклоняет исход старой работы, если владелец продолжил то же поколение до публикации', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = await fixture({
      beforeModel() {
        entered.resolve();
        return release.promise;
      },
    });
    try {
      f.submit(peer);
      await entered.promise;
      await f.life.verify(chat, 'observation_lost');
      const current = f.decide(chat, 'continue');
      release.resolve();
      await vi.waitFor(async () =>
        expect(await f.storage.queue.get(current, 1)).toMatchObject({ outcome: 'interrupted' }),
      );
      expect(f.sends()).toHaveLength(0);
      expect(await f.storage.messages.list(current, { limit: 10 })).toHaveLength(1);
    } finally {
      release.resolve();
      await f.close();
    }
  });

  it.each([
    ['missing', 'suppressed', 'no_reply', 0],
    ['unavailable', 'suppressed', 'reply_unavailable', 0],
    ['other', 'suppressed', 'reply_mismatch', 0],
    ['temporary', 'delivered', 'none', 1],
    ['unlinked', 'unknown', 'publication_failed', 1],
  ] as const)(
    'обычный групповой ответ при проверке вопроса %s',
    async (parent, status, reason, count) => {
      const f = await fixture({ parent, answer: 'Тестовый ответ' });
      try {
        f.submit(peer);
        await vi.waitFor(
          async () => {
            expect((await f.storage.traces.get(f.scopes[0], 1))?.payload.publication).toMatchObject(
              { status, reason },
            );
          },
          { timeout: 4000 },
        );
        expect(f.sends()).toHaveLength(count);
        if (count) expect(f.sends()[0]?.[1].forward).toBeDefined();
        const log = await f.storage.messages.list(f.scopes[0], { limit: 5 });
        if (status === 'delivered') expect(log[1]?.replyToMessageId).toBe('7');
        else expect(log).toHaveLength(1);
      } finally {
        await f.close();
      }
    },
  );

  it.each([false, true])(
    'служебное уведомление остаётся ответом и скрывается от контекста, недоступность reply %s',
    async (replyUnavailable) => {
      const f = await fixture({ empty: true, replyUnavailable });
      try {
        f.submit(peer);
        await vi.waitFor(async () => {
          const trace = await f.storage.traces.get(f.scopes[0], 1);
          expect(trace?.payload.publication.status).toBe(
            replyUnavailable ? 'suppressed' : 'delivered',
          );
        });
        expect(f.sends()).toHaveLength(replyUnavailable ? 0 : 1);
        const log = await f.storage.messages.list(f.scopes[0], { limit: 10 });
        expect(log).toHaveLength(replyUnavailable ? 1 : 2);
        if (!replyUnavailable)
          expect(log[1]).toMatchObject({ replyToMessageId: '7', purpose: 'service_notice' });
        expect(await f.storage.contextMessages.list(f.scopes[0], { limit: 10 })).toHaveLength(1);
        await flushQueue();
      } finally {
        await f.close();
      }
    },
  );
});

describe('служебное приглашение к анкете', () => {
  it('проверяет ID участника отдельно от диапазона адресов бесед', async () => {
    const { formatQuestionnaireInvitation } =
      await import('../src/channels/vk/questionnaire-invitation');
    const invite = (user: UserId) =>
      formatQuestionnaireInvitation({
        questions: 'Ваш интерес?',
        warningDelivered: false,
        recipients: [{ user, name: 'Саша', confirmedAt: 1 }],
      });
    expect(invite('vk:2000000000')).toMatchObject({
      stage: 'questions',
      text: expect.stringContaining('[id2000000000|Саша]'),
    });
    for (const user of ['vk:0', 'vk:-1', 'vk:012', 'vk:9007199254740992', 'tg:12'] as const)
      expect(invite(user)).toBeNull();
  });

  it('отделяет полный список и сохраняет порядок упоминаний у границы длины', async () => {
    const { formatQuestionnaireInvitation } =
      await import('../src/channels/vk/questionnaire-invitation');
    const users = Array.from({ length: 500 }, (_, i) => ({
      user: `vk:${100 + i}` as const,
      name: null,
      confirmedAt: 1,
    }));
    const template = { questions: 'Ваш интерес?', warningDelivered: false };
    const greeting = formatQuestionnaireInvitation({ ...template, recipients: users.slice(0, 2) })!;
    expect(greeting).toMatchObject({ stage: 'questions', notify: true, omitted: 0 });
    const limit = Buffer.byteLength(
      greeting.text + '\nОстальные новички тоже могут ответить на список.',
    );
    const reduced = formatQuestionnaireInvitation(
      { ...template, recipients: [...users].reverse() },
      limit,
    )!;
    expect(reduced).toMatchObject({ stage: 'warning', notify: true });
    expect(reduced.text.match(/\[id\d+\|/gu)?.slice(0, 2)).toEqual(['[id100|', '[id101|']);
    expect(Buffer.byteLength(reduced.text)).toBeLessThanOrEqual(limit);
    expect(reduced.text.match(/\[id\d+\|/gu)!.length + reduced.omitted).toBe(users.length);
    const questions = '[id999|Имя] https://example.test';
    expect(
      formatQuestionnaireInvitation({
        questions,
        warningDelivered: false,
        recipients: users.slice(0, 1),
      }),
    ).toMatchObject({ stage: 'warning', notify: true });
    expect(
      formatQuestionnaireInvitation({
        questions,
        warningDelivered: true,
        recipients: users.slice(0, 1),
      }),
    ).toEqual({ stage: 'questions', notify: false, text: questions, omitted: 0 });
  });

  it('проверяет адрес самой отправки и включает только сформированные каналом упоминания', async () => {
    const { createVkOutbound } = await import('../src/channels/vk/outbound');
    const clock = { tick: 0 };
    const limit = createVkRateLimiter({
      now: () => clock.tick,
      wait: async (ms) => {
        clock.tick += ms;
      },
    });
    let text = '';
    const attempt = vi.fn(async (method: string, args: Record<string, string | number>) => {
      if (method === 'messages.send') text = String(args.message);
      return {
        response:
          method === 'messages.send'
            ? [{ peer_id: peer, conversation_message_id: 123 }]
            : {
                items: [
                  { peer_id: peer, conversation_message_id: 123, from_id: -groupId, date, text },
                ],
              },
      };
    });
    const outbound = createVkOutbound({
      groupId,
      api: createVkApi(groupId, createVkApiCall(attempt, limit)),
    });
    const confirmPart = vi.fn();
    const reserve = vi.fn(() => true);
    const omitted = vi.fn();
    const invitation = {
      sendId: 213,
      prepare: () => ({
        questions: 'Ваш интерес?',
        warningDelivered: false,
        recipients: [{ user: 'vk:52' as const, name: 'Имя][id999|подмена @id888', confirmedAt: 1 }],
        reserve,
      }),
      onOmitted: omitted,
      confirmPart,
    };
    expect((await outbound.sendInvitation({ ...invitation, chatId: 'vk:52' })).kind).toBe('failed');
    expect(attempt).not.toHaveBeenCalled();
    expect((await outbound.sendInvitation({ ...invitation, chatId: chat })).kind).toBe('delivered');
    const request = attempt.mock.calls.find(([method]) => method === 'messages.send')![1];
    expect(request).toMatchObject({ disable_mentions: 0, random_id: 213, peer_ids: String(peer) });
    expect(String(request.message).match(/\[id\d+\|/gu)).toEqual(['[id52|']);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(omitted).toHaveBeenCalledExactlyOnceWith(0);
    expect(confirmPart).toHaveBeenCalledWith(expect.objectContaining({ messageId: '123', text }));
  });
});
