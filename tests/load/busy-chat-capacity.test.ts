import { setTimeout as delay } from 'node:timers/promises';
import { test, expect, vi } from 'vitest';
import {
  profiles,
  outcome,
  totals,
  schedule,
  distribution,
  type Observation,
  type Profile,
} from '../helpers/busy-chat';
import { fixture, peer, answer, mention } from '../helpers/application-response-fixture';
import * as registry from '../../src/storage/queue-registry';
import { recordQueueLoad } from '../helpers/queue-load-fixture';
const now = () => Number(process.hrtime.bigint()) / 1e6;
const wait = (check: () => void) => vi.waitFor(check, { interval: 12, timeout: 10000 });
function observe(rows: Observation[]) {
  const original = registry.queueBackend;
  return vi.spyOn(registry, 'queueBackend').mockImplementation((storage) => {
    const b = original(storage);
    return {
      ...b,
      admitRouted(...args) {
        const start = now();
        const result = b.admitRouted(...args);
        const t = now();
        const r = rows.find((x) => String(x.id) === args[2].messageId);
        if (r) {
          r.write = t - start;
          r.admitted = t;
          r.status =
            result.admission.status === 'not_needed'
              ? (result.decision?.reason ?? 'not_needed')
              : result.admission.status;
          if ('messageId' in result.admission) r.row = result.admission.messageId;
        }
        return result;
      },
      take(...args) {
        const work = b.take(...args);
        if (work) {
          const r = rows.find((x) => x.row === work.messageId);
          if (r) r.started = now();
        }
        return work;
      },
    };
  });
}
type App = Awaited<ReturnType<typeof fixture>>;
function seed(f: App, destination: number, size: number) {
  const insert = f.db.prepare(
    "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,?,?,'user',?,?)",
  );
  f.db.transaction(() => {
    for (let n = 0; n < size; n++) {
      const who = 100 + (n % 120);
      insert.run(
        'vk:' + destination,
        String(n + 1000000),
        'vk:' + who,
        'Автор ' + who,
        'Беседа ' + destination + ' ' + (n % 401 === 0 ? 'пикник' : 'дождь') + ' ' + n,
        f.start - size + n,
      );
    }
  })();
}
async function series(f: App, rows: Observation[], profile: Profile) {
  rows.length = 0;
  const positions = new Map<number, number>();
  const input: number[] = [];
  const base = now();
  const ticks: number[] = [];
  let last = base;
  const sent = new Set<number>();
  const poll = () => {
    const at = now();
    ticks.push(Math.max(0, at - last - 5));
    last = at;
    for (const msg of f.sends) {
      if (sent.has(msg.conversation_message_id)) continue;
      sent.add(msg.conversation_message_id);
      const row = rows.find((r) => r.id === msg.reply_message?.conversation_message_id);
      if (row) {
        row.sends.push({ at, answer: msg.text.startsWith('Готово') });
        row.intervening = input.length - positions.get(row.id)!;
      }
    }
  };
  const timer = setInterval(poll, 5);
  f.complete.mockImplementation(async (q) => {
    const current = JSON.parse(q.messages.findLast((m) => m.role === 'user')!.text!).current
      .text as string;
    const row = rows.find((r) => current.includes('задача ' + r.id + '?'));
    if (row) row.model = now();
    await delay(350);
    if (row) row.finished = now();
    return { ...answer, text: 'Готово ' + current };
  });
  try {
    const events = schedule(profile);
    for (const [index, event] of events.entries()) {
      const id = 10000 + profile.length * 100 + profiles.indexOf(profile) * 1000 + index * 10;
      input.push(id);
      if (event.kind === 'question') {
        const entry: Observation = { id, chat: peer, at: now(), sends: [] };
        rows.push(entry);
        positions.set(id, input.length);
        f.submit(mention + ' задача ' + id + '?', event.author, undefined, peer, false, id);
        if (!index || profile === 'rare') await wait(() => expect(entry.model).toBeDefined());
      } else {
        f.submit(
          event.kind === 'candidate' ? 'Кто помнит, где собираемся?' : 'Фоновый разговор ' + index,
          event.author,
          undefined,
          peer,
          false,
          id,
        );
        await delay(32);
        if (profile === 'rare' && event.index % 3 === 2)
          await wait(() => expect(rows.at(-1)?.sends.length).toBeGreaterThan(0));
      }
    }
    await wait(() =>
      expect(
        f.db.prepare("SELECT count(*) FROM queue_jobs WHERE state!='terminal'").pluck().get(),
      ).toBe(0),
    );
    await delay(120);
    poll();
    const end = now();
    const results = rows.map((row) => outcome(row, end));
    const stats = totals(results);
    expect(stats.duplicates).toBe(0);
    expect(results.every((r) => r.admitted)).toBe(true);
    expect(stats.answers + stats.notices + stats.silent).toBe(rows.length);
    await recordQueueLoad({
      test: 'busy-chat',
      size: 10000,
      profile,
      loop: distribution(ticks),
      maxLag: Math.max(...ticks),
      ...stats,
      results,
    });
  } finally {
    clearInterval(timer);
  }
}
test.each(profiles)('10000 сообщений, серия %s', async (profile) => {
  const rows: Observation[] = [];
  const spy = observe(rows);
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    seed(f, peer, 10000);
    await series(f, rows, profile);
  } finally {
    await f.close();
    spy.mockRestore();
  }
});
