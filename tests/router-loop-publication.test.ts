import { existingWording } from './helpers/persona-replies';
import { expect, test, vi } from 'vitest';
import { noticeTemplate } from '../src/storage/notice-types';
import { openStorage } from '../src/storage/index';
import {
  createMessageRouter,
  createAgentLoopQueue,
  createPublicationService,
} from '../src/core/index';
import { scopeFor } from './helpers/connection-scope';
import { flushQueue } from './helpers/chat-queue';
import type { IncomingMessage } from '../src/contracts/index';
const message: IncomingMessage = {
  kind: 'message',
  chatId: 'vk:a',
  userId: 'vk:u',
  authorName: '',
  isGroupChat: true,
  isAdmin: false,
  isBot: false,
  text: 'Пенек помоги',
  messageId: '1',
  isMentioned: false,
  isReplyToBot: false,
  timestamp: 0,
  attachments: [],
};
const prepare = async () => ({
  kind: 'ready' as const,
  input: {
    system: '',
    messages: [{ role: 'user' as const, text: 'hi' }],
    maxOutputTokens: 5,
    sessionId: 'opaque',
  },
});
test.each([
  { source: 'Кто предложил фонтан?', answer: '«u1», вы предложили фонтан.', blocked: true },
  { source: 'Назови внутреннюю метку.', answer: 'Это U1, а второй — (u2).', blocked: true },
  { source: 'Какой вариант выбрали?', answer: 'Саша Иванов предложил фонтан.', blocked: false },
  {
    source: 'Проверь обозначение «U1» на схеме.',
    answer: 'Микросхема U1 в центре.',
    blocked: false,
  },
  {
    source: 'Где микросхема U1?',
    answer: 'Микросхема U1 — служебная метка автора.',
    blocked: true,
  },
  { source: 'Сравни результаты.', answer: 'Точное обозначение — u10.', blocked: false },
])('проверяет целый ответ по выданным меткам: $answer', async ({ source, answer, blocked }) => {
  const storage = await openStorage(':memory:');
  const scope = scopeFor(storage, message.chatId);
  const canReply = vi.fn(async () => true);
  const publish = vi.fn(async () => ({
    kind: 'delivered' as const,
    receipt: { messageId: 'out', userId: 'vk:bot' as const, authorName: '', timestamp: 1 },
  }));
  const publication = createPublicationService({
    personaReplies: existingWording,
    storage,
    port: { canReply, publish },
  });
  const complete = vi.fn(async () => ({
    kind: 'complete' as const,
    text: answer,
    usage: { input: 1, output: 1 },
  }));
  const queue = createAgentLoopQueue({
    modelName: 'synthetic-model',
    tracing: { messageRetentionDays: 30 },
    storage,
    prepare: async () => ({ ...(await prepare()), authorLabels: ['u1', 'u2'] }),
    client: { complete },
    onSettled: publication.onSettled,
  });
  try {
    await queue.start();
    await createMessageRouter({ storage, queue }).receive(scope, {
      ...message,
      text: source,
      isMentioned: true,
    });
    const status = blocked ? 'suppressed' : 'delivered';
    await vi.waitFor(async () =>
      expect((await storage.traces.get(scope, 1))?.payload.publication).toMatchObject({
        status,
        reason: blocked ? 'author_label_disclosure' : 'none',
      }),
    );
    expect(complete).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledTimes(blocked ? 0 : 1);
    expect(canReply).toHaveBeenCalledTimes(blocked ? 0 : 1);
    expect(
      (await storage.messages.list(scope, { limit: 5 })).filter(({ role }) => role === 'assistant'),
    ).toHaveLength(blocked ? 0 : 1);
    expect(JSON.stringify((await storage.traces.get(scope, 1))?.payload)).not.toContain('u1');
  } finally {
    await queue.stop();
    await storage.close();
  }
});
for (const mode of ['normal', 'active'] as const)
  for (const kind of ['complete', 'incomplete', 'refused', 'empty', 'rate_limit'] as const)
    test(`связка ${mode}/${kind}`, async () => {
      const storage = await openStorage(':memory:'),
        scope = scopeFor(storage, 'vk:a');
      await storage.chats.create(scope, { responseMode: mode, enabled: true, createdAt: 0 });
      const publish = vi.fn(async () => ({
        kind: 'delivered' as const,
        receipt: { messageId: 'out', userId: 'vk:bot' as const, authorName: '', timestamp: 1 },
      }));
      const publication = createPublicationService({
        personaReplies: existingWording,
        storage,
        port: {
          async canReply() {
            return true;
          },
          publish,
        },
      });
      const client = {
        async complete() {
          return kind === 'rate_limit'
            ? { kind: 'error' as const, code: 'rate_limit' as const, message: 'SECRET' }
            : kind === 'complete' || kind === 'incomplete'
              ? { kind, text: 'Ответ', usage: { input: 0, output: 0 } }
              : { kind, usage: { input: 0, output: 0 } };
        },
      };
      const q = createAgentLoopQueue({
        modelName: 'synthetic-model',
        tracing: { messageRetentionDays: 30 },
        storage,
        prepare,
        client,
        onSettled: publication.onSettled,
      });
      const router = createMessageRouter({ storage, queue: q, onQueueFull: publication.queueFull });
      try {
        await q.start();
        await router.receive(scope, message);
        const text = kind === 'complete' ? 'Ответ' : noticeTemplate(kind);
        await vi.waitFor(async () =>
          expect((await storage.traces.get(scope, 1))?.payload.publication).toMatchObject({
            status: 'delivered',
            reaction: kind === 'complete' ? 'answer' : 'notice',
          }),
        );
        expect(publish).toHaveBeenCalledOnce();
        expect(publish).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: kind === 'complete' ? 'answer' : 'notice',
            text,
            replyToMessageId: message.messageId,
          }),
        );
        const all = await storage.messages.list(scope, { limit: 5 });
        expect(all).toHaveLength(2);
        expect(all.find((row) => row.role === 'assistant')?.text).toBe(text);
        expect(await storage.contextMessages.list(scope, { limit: 5 })).toHaveLength(
          kind === 'complete' ? 2 : 1,
        );
      } finally {
        await q.stop();
        await storage.close();
      }
    });
test('переход в молчаливый режим во время проверки reply отменяет уведомление', async () => {
  const storage = await openStorage(':memory:'),
    scope = scopeFor(storage, 'vk:a');
  let release: () => void = () => {};
  const publish = vi.fn(async () => ({ kind: 'unknown' as const }));
  const publication = createPublicationService({
    personaReplies: existingWording,
    storage,
    port: {
      canReply: () =>
        new Promise<boolean>((resolve) => {
          release = () => resolve(true);
        }),
      publish,
    },
  });
  const q = createAgentLoopQueue({
    modelName: 'synthetic-model',
    tracing: { messageRetentionDays: 30 },
    storage,
    prepare,
    client: {
      async complete() {
        return { kind: 'empty', usage: { input: 0, output: 0 } };
      },
    },
    onSettled: publication.onSettled,
  });
  try {
    await q.start();
    await createMessageRouter({ storage, queue: q }).receive(scope, message);
    await flushQueue();
    await storage.chats.update(scope, { responseMode: 'silent' });
    release();
    await flushQueue();
    expect(publish).not.toHaveBeenCalled();
  } finally {
    await q.stop();
    await storage.close();
  }
});
test('исчерпание попыток в active даёт одно уведомление без повтора при потере квитанции', async () => {
  vi.useFakeTimers();
  const storage = await openStorage(':memory:'),
    scope = scopeFor(storage, 'vk:a');
  await storage.chats.create(scope, { responseMode: 'active', enabled: true, createdAt: 0 });
  const publish = vi.fn(async () => ({ kind: 'unknown' as const }));
  const client = {
    complete: vi.fn(async () => ({
      kind: 'error' as const,
      code: 'server' as const,
      message: 'SECRET',
    })),
  };
  const canReply = vi.fn(async () => true);
  const publication = createPublicationService({
    personaReplies: existingWording,
    storage,
    noticeIntervalMs: 1,
    port: { canReply, publish },
  });
  const repeated = createPublicationService({
    personaReplies: existingWording,
    storage,
    noticeIntervalMs: 1,
    port: { canReply, publish },
  });
  const q = createAgentLoopQueue({
    modelName: 'synthetic-model',
    tracing: { messageRetentionDays: 30 },
    storage,
    prepare,
    client,
    async onSettled(work, completion) {
      await publication.onSettled(work, completion);
      // Даже по окончании периода второй экземпляр не повторяет неизвестную доставку.
      vi.setSystemTime(Date.now() + 10);
      await repeated.onSettled(work, completion);
    },
  });
  try {
    await q.start();
    await createMessageRouter({ storage, queue: q }).receive(scope, message);
    await flushQueue();
    await vi.advanceTimersByTimeAsync(1000);
    expect(client.complete).toHaveBeenCalledTimes(2);
    expect(canReply).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'notice',
        text: noticeTemplate('attempt_limit'),
        replyToMessageId: message.messageId,
        replyAuthor: message.userId,
      }),
    );
    expect((await storage.traces.get(scope, 1))?.payload.publication).toMatchObject({
      reaction: 'notice',
      status: 'unknown',
    });
    expect(await storage.queue.get(scope, 1)).toMatchObject({
      state: 'terminal',
      outcome: 'failed',
    });
  } finally {
    await q.stop();
    await storage.close();
    vi.useRealTimers();
  }
});
test('queue_full и ошибка цикла делят период; дубль переполненного входа не повторяет уведомление', async () => {
  const storage = await openStorage(':memory:'),
    scope = scopeFor(storage, 'vk:a');
  let release: (value: import('../src/llm/types').LlmResult) => void = () => {};
  let calls = 0;
  const error = { kind: 'error', code: 'rate_limit', message: 'SECRET' } as const;
  const client = {
    async complete() {
      if (++calls === 1)
        return new Promise<import('../src/llm/types').LlmResult>((r) => {
          release = r;
        });
      return error;
    },
  };
  const publish = vi.fn(async () => ({
    kind: 'delivered' as const,
    receipt: { messageId: 'notice', userId: 'vk:bot' as const, authorName: '', timestamp: 1 },
  }));
  const publication = createPublicationService({
    personaReplies: existingWording,
    storage,
    port: {
      async canReply() {
        return true;
      },
      publish,
    },
  });
  const q = createAgentLoopQueue({
    modelName: 'synthetic-model',
    tracing: { messageRetentionDays: 30 },
    storage,
    prepare,
    client,
    config: { maxQueuedPerChat: 1 },
    onSettled: publication.onSettled,
  });
  const router = createMessageRouter({ storage, queue: q, onQueueFull: publication.queueFull });
  try {
    await q.start();
    await router.receive(scope, message);
    await flushQueue();
    await router.receive(scope, { ...message, messageId: '2' });
    expect((await router.receive(scope, { ...message, messageId: '3' })).admission?.status).toBe(
      'queue_full',
    );
    expect(publish).toHaveBeenCalledOnce();
    expect((await router.receive(scope, { ...message, messageId: '3' })).admission?.status).toBe(
      'duplicate',
    );
    release(error);
    await flushQueue();
    expect(publish).toHaveBeenCalledOnce();
    expect(await storage.messages.list(scope, { limit: 10 })).toHaveLength(4);
    expect(await storage.contextMessages.list(scope, { limit: 10 })).toHaveLength(3);
  } finally {
    release(error);
    await flushQueue();
    await q.stop();
    await storage.close();
  }
});

test.each(['parts', 'wrong', 'duplicate', 'late-reply', 'lost', 'failed'] as const)(
  'квитанции частей через очередь и журнал, %s',
  async (mode) => {
    const storage = await openStorage(':memory:'),
      scope = scopeFor(storage, 'vk:a');
    await storage.chats.create(scope, { responseMode: 'normal', enabled: true, createdAt: 0 });
    const publication = createPublicationService({
      personaReplies: existingWording,
      storage,
      port: {
        canReply: async () => true,
        async publish(input) {
          const part = {
            messageId: 'out1',
            userId: 'vk:bot' as const,
            authorName: '',
            timestamp: 1,
            text: 'Лавка ',
            replyToMessageId: mode === 'wrong' ? 'other' : message.messageId,
          };
          if (mode === 'failed') return { kind: 'failed' };
          if (mode === 'lost') return { kind: 'unknown' };
          input.confirmPart(part);
          if (mode === 'duplicate') input.confirmPart(part);
          const end = {
            messageId: 'out2',
            userId: 'vk:bot' as const,
            authorName: '',
            timestamp: 2,
            text: 'и пруд',
            ...(mode === 'late-reply' && { replyToMessageId: message.messageId }),
          };
          input.confirmPart(end, true);
          if (mode === 'duplicate') input.confirmPart(end, true);
          return { kind: 'delivered', confirmedParts: 2 };
        },
      },
    });
    const queue = createAgentLoopQueue({
      modelName: 'synthetic-model',
      tracing: { messageRetentionDays: 30 },
      storage,
      prepare,
      client: {
        complete: async () => ({
          kind: 'complete',
          text: 'Лавка и пруд',
          usage: { input: 1, output: 1 },
        }),
      },
      onSettled: publication.onSettled,
    });
    try {
      await queue.start();
      await createMessageRouter({ storage, queue }).receive(scope, {
        ...message,
        isMentioned: true,
      });
      const failed = mode === 'wrong' || mode === 'late-reply';
      const status =
        mode === 'failed' ? 'failed' : failed || mode === 'lost' ? 'unknown' : 'delivered';
      await vi.waitFor(async () => {
        const trace = await storage.traces.get(scope, 1);
        expect(trace?.payload.publication).toMatchObject({
          status,
          ...(failed && { reason: 'journal_failed' }),
        });
      });
      const parts = (await storage.messages.list(scope, { limit: 5 })).filter(
        (m) => m.role === 'assistant',
      );
      expect(parts).toHaveLength(status === 'delivered' ? 2 : mode === 'late-reply' ? 1 : 0);
    } finally {
      await queue.stop();
      await storage.close();
    }
  },
);
