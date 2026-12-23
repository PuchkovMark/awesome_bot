import { expect, test, vi } from 'vitest';
import { createChatOnboarding } from '../src/core/chat-onboarding/service';
import type { IntroductionPort } from '../src/core/chat-onboarding/ports';
import { noticeCovers, weatherDisclosure } from '../src/core/chat-onboarding/introduction-text';
import { createLifecycleService } from '../src/core/index';
import { createPersonaReplies } from '../src/app/persona-reply';
import { disclosureStore } from '../src/storage/chat-disclosure-store';
import { openStorage } from '../src/storage/index';
import { installStarterPersonas } from '../src/storage/catalog-admin';
import type { LlmClient } from '../src/llm/types';

const group = 'vk:2000000010';
const direct = 'vk:41';
const owner = 'vk:73';

async function setup() {
  const storage = await openStorage(':memory:');
  installStarterPersonas(storage, 1);
  const stop = new AbortController();
  const lifecycle = createLifecycleService({
    storage,
    ownerId: owner,
    source: {
      async observe() {
        return { bot: 'present', confidence: 'confirmed' };
      },
    },
  });
  const store = disclosureStore(storage);
  const scope = (await lifecycle.verify(group)).scope!;
  const privateScope = (await lifecycle.verify(direct)).scope!;
  await lifecycle.verify(owner);
  store.register(
    {
      provider: 'OpenCode Go',
      dataPolicy: 'history',
      storagePolicy: 'one',
      profileNotice: 'Сведения для участника.',
      detailsText: weatherDisclosure,
      detailsUrl: 'https://example.test/details',
      ownerContact: 'Тестовый контакт',
      change: 'material',
    },
    1,
  );
  const complete = vi.fn<LlmClient['complete']>(async () => ({
    kind: 'complete',
    text: 'Доброго дня!\n{{data}}',
    usage: { input: 13, output: 5 },
  }));
  const publish = vi.fn<IntroductionPort['publish']>(async () => ({
    kind: 'delivered',
    receipt: '11',
  }));
  const writing = vi.fn<IntroductionPort['writing']>(async () => 'allowed');
  const start = () =>
    createChatOnboarding({
      storage,
      lifecycle,
      groups: () => [group],
      provider: 'OpenCode Go',
      signal: stop.signal,
      intervalMs: 10,
      replayWindowMs: 10000,
      port: {
        address: (input, target) => (target === 'owner' ? owner : input.chatId),
        writing,
        publish,
        async confirm() {
          return false;
        },
      },
      personaReplies: createPersonaReplies({
        storage,
        signal: stop.signal,
        client: { complete },
        group: (id) => id === group,
        sessionId: (input) =>
          input.chatId === group ? 'беседа' : input.chatId === owner ? 'создатель' : 'личка',
      }),
    });
  return { storage, stop, scope, privateScope, store, publish, writing, complete, start };
}

test('приветствие и условия проверяются вместе, адресат предупреждения — личка владельца', async () => {
  const f = await setup();
  let denied = true;
  f.writing.mockImplementation(async (_scope, target) =>
    denied && target === 'chat' ? 'denied' : 'allowed',
  );
  const service = f.start();
  const running = service.run();
  try {
    await vi.waitFor(() => expect(f.publish).toHaveBeenCalledTimes(1));
    expect(f.complete.mock.calls[0]?.[0].sessionId).toBe('создатель');
    expect(f.publish.mock.calls[0]?.[1]).toBe('owner');
    expect(f.publish.mock.calls[0]?.[2]).toContain('Доброго дня!');
    expect(service.gate(f.scope).version).toBeNull();
    denied = false;
    await vi.waitFor(() => expect(service.weatherDisclosed(f.scope, 1)).toBe(true));
    const row = f.store.publications(f.scope).find((item) => item.kind === 'introduction')!;
    expect(f.complete.mock.calls[1]?.[0].sessionId).toBe('беседа');
    expect(row.text).toBe(f.publish.mock.calls[1]?.[2]);
    expect(row.text).toMatch(/^Доброго дня!\nПенёк подключён/u);
    for (const text of [
      row.text!.replace('Доброго дня!', 'Лишнее'),
      row.text!.slice(1),
      row.text! + '!',
      row.text!.replace('/помощь', '/стоп'),
    ]) {
      expect(noticeCovers(f.store.latest()!, { ...row, text }, weatherDisclosure)).toBe(false);
    }
    for (const [request] of f.complete.mock.calls) {
      expect(request.tools).toBeUndefined();
      expect(JSON.stringify(request.messages)).not.toMatch(
        /2000000010|Сведения для участника|Тестовый контакт|example\.test/u,
      );
    }
  } finally {
    f.stop.abort();
    await running;
    await f.storage.close();
  }
});

test('неизвестную доставку сверяют по уже подготовленному тексту, без повторной генерации', async () => {
  const f = await setup();
  try {
    f.publish.mockResolvedValueOnce({ kind: 'unknown' });
    await f.start().notifyPrivate(f.privateScope, () => true, true);
    expect(f.store.gate(f.privateScope).version).toBeNull();
    await f.start().notifyPrivate(f.privateScope, () => true, true);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.complete.mock.calls[0]?.[0].sessionId).toBe('личка');
    expect(f.publish).toHaveBeenCalledTimes(2);
    expect(f.publish.mock.calls[0]?.slice(2, 4)).toEqual(f.publish.mock.calls[1]?.slice(2, 4));
    expect(f.publish.mock.calls[1]?.[2]).toContain('Доброго дня!');
    expect(f.store.gate(f.privateScope).version).toBe(1);
  } finally {
    f.stop.abort();
    await f.storage.close();
  }
});

test('недоступность модели даёт единственное техническое сообщение и не открывает доступ', async () => {
  const f = await setup();
  const clock = vi.spyOn(Date, 'now');
  const now = Date.now();
  clock.mockReturnValue(now);
  try {
    const failed = {
      kind: 'empty',
      finishReason: 'stop',
      usage: { input: 20, output: 0 },
    } as const;
    f.complete.mockResolvedValueOnce(failed).mockResolvedValueOnce(failed);
    for (const time of [now, now + 2000, now + 90_000]) {
      clock.mockReturnValue(time);
      await f.start().notifyPrivate(f.privateScope, () => true, true);
      expect(f.store.gate(f.privateScope)).toMatchObject({ journal: false, version: null });
    }
    expect(f.publish).toHaveBeenCalledOnce();
    expect(f.publish.mock.calls[0]?.[2]).toContain('Модель');
    expect(f.store.publications(f.privateScope)[0]).toMatchObject({
      state: 'pending',
      receipt: null,
      text: null,
    });
    clock.mockReturnValue(now + 180_000);
    await f.start().notifyPrivate(f.privateScope, () => true, true);
    expect(f.publish).toHaveBeenCalledTimes(2);
    expect(f.store.gate(f.privateScope).version).toBe(1);
  } finally {
    clock.mockRestore();
    f.stop.abort();
    await f.storage.close();
  }
});
