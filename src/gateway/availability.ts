import type { Database } from 'better-sqlite3';
import {
  vkRecord,
  isVkGroupChat,
  normalizeVkIncoming,
  type VkIncoming,
} from '../channels/vk/normalize';
import { ordinaryGroupRoute } from '../core/message-router/routing';

export function directRequest(message: VkIncoming, group: number) {
  if (!isVkGroupChat(message.peerId)) return message.authorId === message.peerId;
  const reply = message.reply;
  const normalized = normalizeVkIncoming(message, group, reply ? { verifiedReply: reply } : {});
  const route = ordinaryGroupRoute(normalized);
  return route === 'mention' || route === 'reply' || route === 'name';
}

export function chatAccess(db: Database) {
  const current = db.prepare('SELECT generation,allowed,verified FROM gateway_chats WHERE peer=?');
  const revoke = db.prepare('UPDATE gateway_chats SET verified=0 WHERE peer=?');
  const set =
    db.prepare(`INSERT INTO gateway_chats(peer,generation,allowed,verified) VALUES(?,?,?,1)
  ON CONFLICT(peer) DO UPDATE SET generation=excluded.generation,allowed=excluded.allowed,verified=1
  WHERE excluded.generation >= gateway_chats.generation`);
  const check = (peer: number) =>
    current.get(peer) as { generation: number; allowed: number; verified: number } | undefined;
  // При удалении или неразрешённом пробеле не опираемся на последний успешный снимок.
  const observed = new Map<number, number>();
  return {
    check,
    observe(peer: number) {
      observed.set(peer, Date.now() + 60_000);
    },
    known(peer: number) {
      return (observed.get(peer) ?? 0) > Date.now() || !!check(peer)?.verified;
    },
    invalidate(peer: number) {
      observed.delete(peer);
      revoke.run(peer);
    },
    canNotify(peer: number) {
      const access = check(peer);
      return access ? !!(access.allowed && access.verified) : !isVkGroupChat(peer);
    },
    update(snapshot: unknown, only?: number) {
      if (!Array.isArray(snapshot)) throw Error('gateway_state');
      const rows = snapshot.map((raw) => {
        const item = vkRecord(raw);
        const peer = Number(item?.peer),
          generation = Number(item?.generation);
        if (
          !Number.isSafeInteger(peer) ||
          peer < 1 ||
          (only !== undefined && peer !== only) ||
          !Number.isSafeInteger(generation) ||
          generation < 0 ||
          typeof item?.allowed !== 'boolean'
        )
          throw Error('gateway_state');
        return { peer, generation, allowed: Number(item.allowed) };
      });
      db.transaction(() => {
        const active = new Set(rows.map((row) => row.peer));
        for (const [peer, until] of observed)
          if (active.has(peer) || until <= Date.now()) observed.delete(peer);
        if (only === undefined)
          for (const { peer } of db
            .prepare('SELECT peer FROM gateway_chats WHERE verified=1')
            .all() as { peer: number }[])
            if (!active.has(peer)) revoke.run(peer);
        for (const { peer, generation, allowed } of rows) set.run(peer, generation, allowed);
      })();
    },
  };
}
export type Access = ReturnType<typeof chatAccess>;
