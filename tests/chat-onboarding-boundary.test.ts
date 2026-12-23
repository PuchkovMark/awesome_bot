import { existingWording } from './helpers/persona-replies';
import { expect, test, vi } from 'vitest';
import { createChatOnboarding } from '../src/core/chat-onboarding/service';
import type { IntroductionPort } from '../src/core/chat-onboarding/ports';
import { createLifecycleService } from '../src/core/index';
import { disclosureStore } from '../src/storage/chat-disclosure-store';
import { openStorage } from '../src/storage/index';

test('запрет отправки даёт одно предупреждение владельцу, а неизвестная доставка вступления сохраняет паузу', async () => {
  const storage = await openStorage(':memory:');
  const stop = new AbortController();
  const lifecycle = createLifecycleService({
    storage,
    ownerId: 'vk:73',
    source: {
      async observe() {
        return { bot: 'present', confidence: 'confirmed' };
      },
    },
  });
  const chat = 'vk:2000000010';
  const store = disclosureStore(storage);
  const scope = (await lifecycle.verify(chat)).scope!;
  store.register(
    {
      provider: 'OpenCode Go',
      dataPolicy: 'history',
      storagePolicy: 'one',
      detailsText: 'Подробности',
      detailsUrl: 'https://example.test/details',
      ownerContact: 'Тестовый контакт',
      change: 'material',
    },
    1,
  );
  let writing = false;
  const publish = vi.fn<IntroductionPort['publish']>(async (_scope, target) =>
    target === 'owner' ? { kind: 'delivered', receipt: '7' } : { kind: 'unknown' },
  );
  const rightCheck = vi.fn<IntroductionPort['writing']>(async (_scope, target) =>
    target === 'owner' || writing ? 'allowed' : 'denied',
  );
  const service = createChatOnboarding({
    personaReplies: existingWording,
    storage,
    lifecycle,
    groups: () => [chat],
    provider: 'OpenCode Go',
    signal: stop.signal,
    intervalMs: 5,
    port: {
      address: () => 'vk:73',
      writing: rightCheck,
      publish,
      async confirm() {
        return false;
      },
    },
  });
  const running = service.run();
  try {
    await vi.waitFor(() =>
      expect(store.publications(scope).find((row) => row.kind === 'owner')?.state).toBe(
        'delivered',
      ),
    );
    await vi.waitFor(() => expect(rightCheck.mock.calls.length).toBeGreaterThan(6));
    expect(publish.mock.calls.map(([, target]) => target)).toEqual(['owner']);
    writing = true;
    await vi.waitFor(() =>
      expect(store.publications(scope).find((row) => row.kind === 'introduction')?.state).toBe(
        'unknown',
      ),
    );
    const checks = rightCheck.mock.calls.length;
    await vi.waitFor(() => expect(rightCheck.mock.calls.length).toBeGreaterThan(checks + 1));
    expect(publish.mock.calls.map(([, target]) => target)).toEqual(['owner', 'chat']);
    expect(service.capture(scope)()).toEqual({ journal: false, respond: false, version: null });
  } finally {
    stop.abort();
    await running;
    await storage.close();
  }
});

test.each(['редактирование', 'просмотр серии', 'прогноз'])(
  'для прежней беседы %s открывается после одной подтверждённой публикации новых условий',
  async (mode) => {
    const weather = mode === 'прогноз';
    const album = mode === 'просмотр серии';
    const {
      webSearchDisclosure,
      previousImageGenerationDisclosure,
      previousMessagePhotoDisclosure,
    } = await import('../src/core/chat-onboarding/introduction-text');
    const storage = await openStorage(':memory:');
    const stop = new AbortController();
    const lifecycle = createLifecycleService({
      storage,
      ownerId: 'vk:73',
      source: {
        async observe() {
          return { bot: 'present', confidence: 'confirmed' };
        },
      },
    });
    const chat = 'vk:2000000010';
    const store = disclosureStore(storage);
    const scope = (await lifecycle.verify(chat)).scope!;
    store.register(
      {
        provider: 'OpenCode Go',
        dataPolicy: 'history',
        storagePolicy: 'one',
        detailsText: weather
          ? webSearchDisclosure
          : album
            ? previousMessagePhotoDisclosure
            : previousImageGenerationDisclosure,
        detailsUrl: 'https://example.test/details',
        ownerContact: 'Тестовый контакт',
        change: 'material',
      },
      1,
    );
    let allowed = true;
    const publish = vi.fn<IntroductionPort['publish']>(async () => ({
      kind: 'delivered',
      receipt: '7',
    }));
    const service = createChatOnboarding({
      personaReplies: existingWording,
      storage,
      lifecycle,
      groups: () => [chat],
      provider: 'OpenCode Go',
      signal: stop.signal,
      intervalMs: 8,
      port: {
        writing: async () => (allowed ? 'allowed' : 'unknown'),
        publish,
        async confirm() {
          return false;
        },
      },
    });
    const running = service.run();
    try {
      await vi.waitFor(() => expect(service.gate(scope).version).toBe(1));
      allowed = false;
      const update = weather
        ? service.configureWeather
        : album
          ? service.configurePhotos
          : service.configureImageGeneration;
      const disclosed = weather
        ? service.weatherDisclosed
        : album
          ? service.photoDisclosed
          : service.imageGenerationDisclosed;
      update();
      update();
      expect(store.latest()?.version).toBe(2);
      expect(service.gate(scope).version).toBeNull();
      expect(disclosed(scope, 1)).toBe(false);
      expect(disclosed(scope, 2)).toBe(false);
      allowed = true;
      await vi.waitFor(() => expect(disclosed(scope, 2)).toBe(true));
      expect(publish).toHaveBeenCalledTimes(2);
      const [intro, change] = publish.mock.calls.map((call) => call[2]);
      expect(intro).toMatch(/^Пенёк подключён к беседе\./u);
      expect(change).toMatch(/^Обновились условия работы Пенька\./u);
      expect(change).not.toMatch(/https?:|OpenCode|OpenAI|Open-Meteo|факты/u);
      expect(store.publications(scope).at(-1)).toMatchObject({
        text: change,
        state: 'delivered',
        receipt: '7',
        version: 2,
      });
      expect(store.publications(scope).filter((r) => r.kind === 'update')).toHaveLength(1);
    } finally {
      stop.abort();
      await running;
      await storage.close();
    }
  },
);
