import { expect, test } from 'vitest';
import { gatewayStand } from './helpers/gateway-stand';
import { attachmentRelay } from '../src/gateway/attachments';

test('клиент видит только одноразовый адрес, ссылка проверяется до и после скачивания', async () => {
  const url = 'https://docs.userapi.com/check?access_key=secret';
  let downloads = 0;
  const s = await gatewayStand({
    async request() {
      return {
        items: [
          {
            conversation_message_id: 4,
            attachments: [
              {
                doc: {
                  url,
                  access_key: 'secret',
                  access_token: 'secret',
                  preview: { upload_key: 'secret' },
                },
              },
            ],
          },
        ],
      };
    },
    async media(input) {
      expect(String(input)).toBe(url);
      downloads++;
      return new Response('данные');
    },
  });
  try {
    const client = await s.startBot();
    const read = async () => {
      const answer = await client.api.request(
        'messages.getByConversationMessageId',
        {
          peer_id: s.group,
          conversation_message_ids: '4',
        },
        {},
      );
      expect(JSON.stringify(answer)).not.toContain('secret');
      return (answer as { items: [{ attachments: [{ doc: { url: string } }] }] }).items[0]
        .attachments[0].doc.url;
    };
    const token = await read();
    expect(await (await client.documentFetch(token)).text()).toBe('данные');
    await expect(client.documentFetch(token)).rejects.toThrow();
    await expect(client.documentFetch(url)).rejects.toThrow();
    const stale = await read();
    s.change({ ready: true, chats: [{ peer: s.group, generation: 2, allowed: true }] });
    await read();
    await expect(client.documentFetch(stale)).rejects.toThrow();
    expect(downloads).toBe(1);
  } finally {
    await s.close();
  }
});
test('отзыв во время передачи, запрет редиректа к недоверенному получателю и обрыв', async () => {
  let current = true;
  const calls: string[] = [];
  const relay = attachmentRelay(
    () => current,
    async (input) => {
      calls.push(String(input));
      if (calls.length === 1)
        return new Response(null, {
          status: 302,
          headers: { location: 'https://untrusted.invalid/test' },
        });
      current = false;
      return new Response('закрыто');
    },
  );
  const token = () =>
    relay.redact({ url: 'https://docs.userapi.com/test' }, 73, 'epoch') as { url: string };
  const signal = new AbortController().signal;
  await expect(relay.consume(token(), signal)).rejects.toThrow();
  await expect(relay.consume(token(), signal)).rejects.toThrow();
  current = true;
  const last = token();
  relay.close();
  await expect(relay.consume(last, signal)).rejects.toThrow();
  expect(calls).toEqual(Array(2).fill('https://docs.userapi.com/test'));
});
