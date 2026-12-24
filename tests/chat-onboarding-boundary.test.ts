import { expect, test, vi } from 'vitest';
import { createChatOnboarding } from '../src/core/chat-onboarding/service';
import type { IntroductionPort } from '../src/core/chat-onboarding/ports';
import { createLifecycleService } from '../src/core/index';
import { introductionStore } from '../src/storage/chat-introduction-store';
import { openStorage } from '../src/storage/index';

test('запрет отправки даёт одно предупреждение владельцу, а неизвестная доставка вступления не запускает новые отправки без окна повтора', async () => {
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
  const store = introductionStore(storage);
  const scope = (await lifecycle.verify(chat)).scope!;
  let writing = false;
  const publish = vi.fn<IntroductionPort['publish']>(async (_scope, target) =>
    target === 'owner' ? { kind: 'delivered', receipt: '7' } : { kind: 'unknown' },
  );
  const rightCheck = vi.fn<IntroductionPort['writing']>(async (_scope, target) =>
    target === 'owner' || writing ? 'allowed' : 'denied',
  );
  const service = createChatOnboarding({
    storage,
    lifecycle,
    groups: () => [chat],
    signal: stop.signal,
    intervalMs: 5,
    port: {
      address: () => 'vk:73',
      writing: rightCheck,
      publish,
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
  } finally {
    stop.abort();
    await running;
    await storage.close();
  }
});
