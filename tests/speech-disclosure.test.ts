import { existingWording } from './helpers/persona-replies';
import { expect, test, vi } from 'vitest';
import { createLifecycleService } from '../src/core/index';
import { createChatOnboarding } from '../src/core/chat-onboarding/service';
import {
  previousSpeechDisclosure,
  speechDisclosure,
} from '../src/core/chat-onboarding/introduction-text';
import { disclosureStore } from '../src/storage/chat-disclosure-store';
import { openStorage } from '../src/storage/index';

test.each(['vk:41', 'vk:2000000041'] as const)(
  'разрешение на речь в %s связано с квитанцией и текстом новой версии',
  async (chat) => {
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
      const scope = (await lifecycle.verify(chat)).scope!;
      const store = disclosureStore(storage);
      const old = store.register(
        {
          provider: 'OpenCode Go',
          dataPolicy: 'history',
          storagePolicy: 'chat',
          detailsText: previousSpeechDisclosure,
          detailsUrl: 'https://example.test/details',
          ownerContact: 'Тест',
          change: 'material',
        },
        1,
      );
      const intro = store.ensure(scope, 'introduction', old);
      store.finish(
        scope,
        store.claim(scope, intro.id, previousSpeechDisclosure, 1)!,
        'delivered',
        2,
        null,
        '1',
      );
      const onboarding = createChatOnboarding({
        personaReplies: existingWording,
        storage,
        lifecycle,
        groups: () => [chat],
        provider: 'OpenCode Go',
        signal: new AbortController().signal,
        port: { writing: vi.fn(), publish: vi.fn(), confirm: vi.fn() },
      });
      const before = onboarding.capture(scope);
      onboarding.configureSpeech();
      onboarding.configureSpeech();
      const current = store.latest()!;
      expect(current.version).toBe(old + 1);
      expect(current.detailsText).toBe(speechDisclosure);
      expect(onboarding.speechDisclosed(scope, old)).toBe(false);
      const row = store.ensure(scope, 'update', current.version);
      store.finish(
        scope,
        store.claim(scope, row.id, speechDisclosure, 3)!,
        'unknown',
        4,
        'unconfirmed',
        null,
      );
      expect(onboarding.speechDisclosed(scope, current.version)).toBe(false);
      store.confirm(scope, row.id, '2', 5);
      expect(onboarding.speechDisclosed(scope, current.version)).toBe(true);
      expect(before().respond).toBe(false);
    } finally {
      await storage.close();
    }
  },
);
