import { expect, test, vi } from 'vitest';
import { createChatOnboarding } from '../src/core/chat-onboarding/service';
import { createLifecycleService } from '../src/core/index';
import { openStorage } from '../src/storage/index';
import type { IntroductionPort } from '../src/core/chat-onboarding/ports';
import { introductionStore } from '../src/storage/chat-introduction-store';

test('приветствие не зависит от доступности персонажа, для повтора использует прежний текст и ключ', async () => {
  const storage = await openStorage(':memory:');
  try {
    const lifecycle = createLifecycleService({
      storage,
      ownerId: 'vk:73',
      source: {
        async observe() {
          return { bot: 'present', confidence: 'confirmed' };
        },
      },
    });
    const group = 'vk:2000000010';
    const scope = (await lifecycle.verify(group)).scope!;
    const publish = vi
      .fn<IntroductionPort['publish']>()
      .mockResolvedValueOnce({ kind: 'unknown' })
      .mockResolvedValueOnce({ kind: 'delivered', receipt: '1' });
    const service = createChatOnboarding({
      storage,
      lifecycle,
      groups: () => [group],
      signal: new AbortController().signal,
      replayWindowMs: 60000,
      port: { writing: async () => 'allowed', publish },
    });
    await service.reconcile(group);
    await service.reconcile(group);
    await service.reconcile(group);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[1]!.slice(0, 4)).toEqual(publish.mock.calls[0]!.slice(0, 4));
    expect(introductionStore(storage).publications(scope)).toMatchObject([
      { kind: 'introduction', state: 'delivered', attempt: 2 },
    ]);
  } finally {
    await storage.close();
  }
});
