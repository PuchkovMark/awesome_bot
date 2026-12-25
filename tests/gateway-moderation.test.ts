import { expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { moderate } from '../src/gateway/moderation';
import { gatewaySchema } from '../src/gateway/migrations';
import type { VkApiCall } from '../src/channels/vk/api';

test.each([14, 2_000_000_000, 3_000_000_042, 10_000_000_042])(
  'шлюз сверяет реплику, период участия и повтор для ID %i',
  async (person) => {
    const db = new Database(':memory:');
    try {
      db.exec(gatewaySchema);
      const target = 2000000041,
        verify = 'q'.repeat(36);
      let member = true,
        rights = true,
        allowed = true;
      const writes: string[] = [];
      const request: VkApiCall = async (method, p) => {
        if (method === 'messages.getConversationMembers')
          return { items: member ? [{ member_id: person, join_date: 10, can_kick: true }] : [] };
        if (method === 'messages.getConversationsById')
          return {
            items: [
              {
                peer: { id: target },
                chat_settings: { state: 'in', acl: { can_moderate: rights } },
              },
            ],
          };
        if (method === 'messages.getByConversationMessageId')
          return {
            items: [{ from_id: person, date: 100, peer_id: target, conversation_message_id: 22 }],
          };
        writes.push(method);
        if (method === 'messages.removeChatUser') {
          expect(p).toEqual({ chat_id: 41, member_id: person });
          member = false;
          return 1;
        }
        if (method === 'messages.delete') {
          expect(p).toEqual({ cmids: 22, peer_id: target, delete_for_all: 1 });
          return [{ conversation_message_id: 22, peer_id: target, response: 1 }];
        }
        throw Error('unexpected');
      };
      const call = (action: unknown, generation = 1) =>
        moderate(
          db,
          { request },
          { check: () => ({ generation: 1, allowed: 1, verified: 1 }) },
          { call: async () => allowed },
          { target, generation, verify, action },
          new AbortController().signal,
        );
      const item = {
        kind: 'delete',
        user: `vk:${person}`,
        id: 'delete-1',
        messageId: '22',
        timestamp: 100000,
      };
      expect(await call({ ...item, user: 'vk:13' })).toBe('rejected');
      expect(await call({ ...item, from: 'vk:14' })).toBe('rejected');
      expect(await call(item, 2)).toBe('rejected');
      rights = false;
      expect(await call(item)).toBe('rejected');
      rights = true;
      allowed = false;
      expect(await call(item)).toBe('rejected');
      allowed = true;
      expect(await call(item)).toBe('confirmed');
      expect(await call(item)).toBe('confirmed');
      const kick = { kind: 'kick', id: 'kick-0001', user: item.user, joinedAt: 10000 };
      member = false;
      expect(await call(kick)).toBe('rejected');
      member = true;
      expect(await call({ ...kick, joinedAt: 1 })).toBe('rejected');
      expect(await call(kick)).toBe('confirmed');
      member = true;
      expect(await call(kick)).toBe('confirmed');
      expect(writes).toEqual(['messages.delete', 'messages.removeChatUser']);
    } finally {
      db.close();
    }
  },
);
