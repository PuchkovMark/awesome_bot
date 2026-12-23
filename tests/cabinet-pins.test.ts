import { expect, test, vi } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { contextCapabilities } from './helpers/context';
import type { ActionPort } from '../src/contracts/actions';
import { messageHash } from '../src/storage/pin-requests';
test.each(['owner', 'local'] as const)(
  '%s · закрепление проверяет текст и прежний закреп, согласование снятия не вызывает unpin',
  async (view) => {
    const hash = messageHash('Правила');
    let pinned: string | null = null;
    const perform = vi.fn<ActionPort['perform']>(async (_scope, a, allow) => {
      if (!(await allow())) return { status: 'rejected' };
      if (a.kind === 'inspect')
        return {
          status: 'confirmed',
          pinned,
          targetHash: hash,
          canPin: true,
          ...(pinned && { previousHash: hash }),
        };
      if (a.kind === 'pin') {
        pinned = '12';
        return { status: 'confirmed' };
      }
      return { status: 'rejected' };
    });
    const { scope, actor, storage, controls } = await controlFixture({
      adapter: {
        actions: { perform },
        capabilities: async ({ chatId }) => contextCapabilities(chatId),
      },
    });
    const { save } = controls(view);
    try {
      await storage.messages.append(scope, {
        chatId: scope.chatId,
        messageId: '12',
        authorName: 'Тест',
        role: 'user',
        senderBot: false,
        userId: actor,
        text: 'Правила',
        timestamp: Date.now(),
      });
      const pin = {
        kind: 'pin',
        target: '12',
        hash,
        previous: null,
        prompt: null,
        decision: 'pin',
      } as const;
      expect(await save(pin)).toBe('conflict');
      expect(await save(pin, true)).toBe('done');
      expect(await save({ ...pin, decision: 'manual', previous: '12' }, true)).toBe('manual');
      expect(perform.mock.calls.map(([, a]) => a.kind).filter((x) => x !== 'inspect')).toEqual([
        'pin',
      ]);
    } finally {
      await storage.close();
    }
  },
);
