import { createVkLongPoll } from '../../src/channels/vk/long-poll';
import type { VkPollTransport } from '../../src/channels/vk/long-poll';
import { waitForVkRead } from '../../src/channels/vk/rate-limit';

/** Страница доступна повторно по тому же ts, через остановку приложения и замену ключа. */
export function vkPollPages() {
  const pages: unknown[][] = [];
  let changed = Promise.withResolvers<void>();
  let afterPage: (() => void) | undefined;
  const requests: string[] = [];
  let key = 0;
  const transport: VkPollTransport = {
    async run(listener, signal) {
      let first = true;
      await createVkLongPoll({
        api: {
          getLongPollServer: async () => ({
            server: 'https://lp.vk.ru/test',
            key: String(++key),
            ts: String(pages.length),
          }),
        },
        async fetch(input) {
          const url = new URL(String(input)),
            cursor = url.searchParams.get('ts')!;
          requests.push(cursor);
          const i = Number(cursor);
          if (!first && !pages[i] && url.searchParams.get('wait') !== '0')
            await waitForVkRead(changed.promise, signal);
          first = false;
          return Response.json({ ts: String(pages[i] ? i + 1 : i), updates: pages[i] ?? [] });
        },
      }).run(
        {
          ...listener,
          async onUpdates(updates) {
            const accepted = await listener.onUpdates(updates);
            if (updates.length && afterPage) {
              const notify = afterPage;
              afterPage = undefined;
              notify();
              if (!signal.aborted)
                await new Promise<void>((resolve) =>
                  signal.addEventListener('abort', () => resolve(), { once: true }),
                );
            }
            return accepted !== false;
          },
        },
        signal,
      );
    },
  };
  return {
    transport,
    requests,
    add(...updates: unknown[]) {
      pages.push(updates);
      changed.resolve();
      changed = Promise.withResolvers<void>();
    },
    stopBeforeAcknowledgement() {
      const entered = Promise.withResolvers<void>();
      afterPage = entered.resolve;
      return entered.promise;
    },
  };
}

export function pollMessage(peer: number, cmid: number, text: string, from = 41) {
  return {
    type: 'message_new',
    group_id: 314,
    object: {
      message: {
        peer_id: peer,
        conversation_message_id: cmid,
        from_id: from,
        date: Math.floor(Date.now() / 1000),
        text,
      },
    },
  };
}
