import type { createHistoryFormatter } from '../core/context/format';
import type { ContextRecord } from '../storage/context-types';
import type { HybridSnapshot } from '../storage/context-reader';
import type { ToolReply } from './registry';

export function formatHybrid(
  snapshot: HybridSnapshot,
  formatter: ReturnType<typeof createHistoryFormatter>,
  limit: number,
  from: unknown,
  to: unknown,
  fits: (text: string) => boolean,
  reference?: (id: number) => string,
  addressReference?: (id: number) => string,
): ToolReply {
  type Entry = ReturnType<typeof formatter.entry>;
  const shown = new Map<
    number,
    { row: ContextRecord; entry: Entry; ref: string; replyTo?: string; match: boolean }
  >();
  const primaries = new Set(snapshot.hits.map((hit) => hit.message.id));
  const replyCounts = new Map<number, number>();
  function serialize() {
    const entries = [...shown.values()];
    const times = entries.map((e) => e.row.timestamp);
    return JSON.stringify({
      kind: 'untrusted_chat_data',
      coverage: snapshot.coverage,
      from: from ?? null,
      to: to ?? null,
      found: snapshot.found,
      shown: entries.filter((e) => e.match).length,
      ...(times.length && {
        first: new Date(Math.min(...times)).toISOString(),
        last: new Date(Math.max(...times)).toISOString(),
      }),
      incompleteReplies: [...replyCounts].some(
        ([id, count]) => entries.filter((e) => e.replyTo === shown.get(id)?.ref).length < count,
      ),
      messages: entries.map(({ row, entry, ref, match, replyTo }) => ({
        ...(addressReference && { messageRef: addressReference(row.id) }),
        ...entry,
        ref,
        match,
        replyTo,
      })),
    });
  }
  function add(row: ContextRecord, replyTo?: string) {
    const existing = shown.get(row.id);
    if (existing) {
      if (replyTo && !existing.replyTo) {
        existing.replyTo = replyTo;
        if (!fits(serialize())) delete existing.replyTo;
      }
      return true;
    }
    if (shown.size >= limit) return false;
    const entry = formatter.entry({ message: row, truncated: row.truncated });
    const item = {
      row,
      entry,
      match: primaries.has(row.id),
      ref: reference?.(row.id) ?? 'm' + (shown.size + 1),
      ...(replyTo && { replyTo }),
    };
    shown.set(row.id, item);
    if (fits(serialize())) return true;
    const text = Array.from(entry.text),
      name = Array.from(entry.author);
    let lo = 1,
      hi = Math.max(text.length, name.length),
      best: Entry | undefined;
    while (lo <= hi) {
      const n = Math.floor((lo + hi) / 2);
      item.entry = {
        ...entry,
        text:
          text.length > n && row.truncated && n >= 9
            ? text.slice(0, Math.floor((n - 3) / 2)).join('') +
              ' … ' +
              text.slice(-Math.ceil((n - 3) / 2)).join('')
            : text.slice(0, n).join(''),
        author: name.slice(0, n).join(''),
        truncated: true,
      };
      if (fits(serialize())) {
        best = item.entry;
        lo = n + 1;
      } else hi = n - 1;
    }
    if (best) {
      item.entry = best;
      return true;
    }
    shown.delete(row.id);
    return false;
  }
  if (!fits(serialize())) return { text: '{}', budgetExhausted: true, outcome: 'failed' };
  for (const { message, replies, replyCount } of snapshot.hits) {
    replyCounts.set(message.id, replyCount);
    if (!add(message)) {
      replyCounts.delete(message.id);
      break;
    }
    for (const reply of replies) if (!add(reply, shown.get(message.id)!.ref)) break;
  }
  return {
    text: serialize(),
    current: snapshot.current,
    sourceIds: [...shown.keys()],
    authorLabels: [...shown.values()].flatMap(({ entry, ref }) => [
      ...(entry.authorLabel ? [entry.authorLabel] : []),
      ...(!reference && formatter.group ? [ref] : []),
    ]),
  };
}
