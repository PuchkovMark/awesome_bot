import { semanticHistoryStore } from '../../src/storage/semantic-history-store';
import { chatSummaryStore } from '../../src/storage/chat-summary-store';
import { cpus, totalmem } from 'node:os';
import { embeddingVersion } from '../../src/embeddings/e5';
import { hybridHistory } from '../../src/storage/hybrid-history';
import type { ConnectionScope } from '../../src/contracts/index';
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
const wait = (check: () => void) => vi.waitFor(check, { interval: 12, timeout: 600000 });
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
interface Scene {
  size: number;
  scope: ConnectionScope;
  query: (fixed?: boolean) => void;
  index: () => number;
  summary: () => number;
}
const controls = ['regular', 'fixed', 'index', 'summary', 'slow'] as const;
interface Trial {
  factor?: (typeof controls)[number];
  rooms: Scene[];
  distribution: 'total' | 'each';
  iteration: number;
  serial: number;
}
async function series(
  f: App,
  rows: Observation[],
  profile: Profile,
  trial?: Trial,
  recall?: 'title' | 'meaning',
) {
  rows.length = 0;
  const count = trial?.rooms.length ?? 1;
  const background: number[] = [];
  const factor = trial?.factor ?? 'regular';
  const checked = new Set<number>();
  let withEvidence = 0;
  const assessments = f.assess.mock.calls.length;
  const initial = f.sends.length;
  const positions = new Map<number, number>();
  const input: number[] = [];
  // На холодной базе задание может завершиться по сроку до генерации или доставки.
  // Это результат замера, а не повод выбросить всю серию.
  const state = f.db.prepare('SELECT state FROM queue_jobs WHERE message_id=?').pluck();
  const done = (r: Observation) =>
    r.admitted !== undefined &&
    (r.status !== 'queued' || (r.row !== undefined && state.get(r.row) === 'terminal'));
  const base = now();
  const ticks: number[] = [];
  let last = base;
  const sent = new Set<number>();
  const poll = () => {
    const at = now();
    ticks.push(Math.max(0, at - last - 5));
    last = at;
    for (const msg of f.sends.slice(initial)) {
      if (sent.has(msg.conversation_message_id)) continue;
      sent.add(msg.conversation_message_id);
      const row = rows.find((r) => r.id === msg.reply_message?.conversation_message_id);
      if (row) {
        row.sends.push({ at, answer: msg.text.startsWith('Готово') });
        row.intervening = input
          .slice(positions.get(row.id)!)
          .filter((room) => room === row.chat).length;
      }
    }
  };
  const timer = setInterval(poll, 5);
  f.complete.mockImplementation(async (q) => {
    const current = JSON.parse(q.messages.findLast((m) => m.role === 'user')!.text!).current
      .text as string;
    const row = rows.find((r) => current.includes('задача ' + r.id + '?'));
    if (row) row.model = now();
    if (recall) {
      const data = JSON.parse(q.messages.findLast((m) => m.role === 'user')!.text!);
      if (data.topicEvidence?.statements?.some((s: { text: string }) => s.text.includes('пикник')))
        withEvidence++;
    }
    if (row && trial && !checked.has(row.chat)) {
      checked.add(row.chat);
      const begin = now();
      const room = trial.rooms[row.chat - peer]!;
      room.query(factor === 'fixed');
      row.search = now() - begin;
    }
    await delay(factor === 'slow' ? 1050 : 350);
    if (row) row.finished = now();
    return { ...answer, text: 'Готово ' + current };
  });
  try {
    const events = schedule(profile);
    for (const [index, event] of events.entries()) {
      const ids =
        trial?.distribution === 'total'
          ? [event.index % count]
          : Array.from({ length: count }, (_, i) => i);
      const added: Observation[] = [];
      for (const room of ids) {
        const id = 10000 + (trial?.serial ?? 0) * 2000 + index * 50 + room * 10;
        const chat = peer + room;
        input.push(chat);
        if (event.kind === 'question') {
          const entry: Observation = { id, chat, at: now(), sends: [] };
          added.push(entry);
          rows.push(entry);
          positions.set(id, input.length);
          const question = recall
            ? ' Что решили про «' + (recall === 'title' ? 'пикник' : 'отдых на поляне') + '»?'
            : '';
          f.submit(
            mention + question + ' задача ' + id + '?',
            event.author,
            undefined,
            chat,
            false,
            id,
          );
        } else
          f.submit(
            event.kind === 'candidate'
              ? 'Кто помнит, где собираемся?'
              : 'Фоновый разговор ' + index,
            event.author,
            undefined,
            chat,
            false,
            id,
          );
      }
      if (trial && index === 1 && (factor === 'index' || factor === 'summary')) {
        for (const scene of trial.rooms)
          background.push(factor === 'index' ? scene.index() : scene.summary());
      }
      if (event.kind === 'question') {
        if (!index || profile === 'rare')
          await wait(() => expect(added.every((r) => r.model !== undefined || done(r))).toBe(true));
      } else {
        await delay(32);
        if (profile === 'rare' && event.index % 3 === 2)
          await wait(() => expect(rows.every((r) => r.sends.length > 0 || done(r))).toBe(true));
      }
    }
    await wait(() => expect(rows.every((r) => r.admitted !== undefined)).toBe(true));
    await wait(() =>
      expect(
        f.db.prepare("SELECT count(*) FROM queue_jobs WHERE state!='terminal'").pluck().get(),
      ).toBe(0),
    );
    await delay(120);
    poll();
    const end = now();
    const results = rows.map((row) => outcome(row, end));
    const trace = f.db.prepare(
      "SELECT outcome,json_extract(payload,'$.publication.reason') AS reason,json_extract(payload,'$.publication.rowId') AS rule FROM response_traces WHERE message_id=?",
    );
    const diagnostics = results.map((r) => trace.get(r.row!));
    const stats = totals(results);
    expect(stats.duplicates).toBe(0);
    expect(results.every((r) => r.admitted)).toBe(true);
    expect(stats.answers + stats.notices + stats.silent).toBe(rows.length);
    await recordQueueLoad({
      test: recall ? 'discussion-' + recall : trial ? 'matrix' : 'busy-chat',
      ...(recall && { withEvidence }),
      size: trial?.rooms[0]?.size ?? 10000,
      count,
      distribution: trial?.distribution ?? 'each',
      iteration: trial?.iteration,
      assessments: f.assess.mock.calls.length - assessments,
      elapsed: end - base,
      memory: process.memoryUsage().rss,
      diagnostics,
      factor,
      background,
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

function indexRoom(f: App, scope: ConnectionScope, size: number): Scene {
  const key = scope.chatId;
  const id = Number(key.split(':')[1]);
  seed(f, id, size);
  const cutoffId = Number(
    f.db.prepare('SELECT max(id)+1 FROM messages WHERE chat_id=?').pluck().get(key),
  );
  const vector = new Float32Array(384);
  vector[0] = 1;
  const other = new Float32Array(384);
  other[1] = 1;
  f.db
    .prepare(
      'INSERT INTO semantic_history_state(chat_id,generation,version,ceiling,cursor) VALUES(?,?,?,?,?)',
    )
    .run(key, scope.generation, embeddingVersion, cutoffId - 1, cutoffId - 1);
  f.db
    .prepare(
      `INSERT INTO semantic_history_items(chat_id,generation,message_id,fresh,queued_at,vector)
 SELECT chat_id,?,id,0,?,CASE WHEN text LIKE '%пикник%' THEN ? ELSE ? END FROM messages WHERE chat_id=? AND role='user'`,
    )
    .run(scope.generation, f.start, Buffer.from(vector.buffer), Buffer.from(other.buffer), key);
  const coverage = f.db
    .prepare(
      `SELECT count(*) AS visible,count(i.vector) AS indexed,count(distinct m.user_id) AS authors FROM personal_visible_messages m LEFT JOIN semantic_history_items i ON i.message_id=m.id AND i.generation=? WHERE m.chat_id=? AND m.role='user' AND m.purpose='conversation'`,
    )
    .get(scope.generation, key);
  expect(coverage).toEqual({ visible: size, indexed: size, authors: 120 });
  let reference: ReturnType<typeof hybridHistory> | undefined;
  function query(fixed = false) {
    const result =
      fixed && reference
        ? reference
        : hybridHistory(
            f.storage,
            scope,
            { kind: 'search', query: 'пикник', limit: 5, cutoffId },
            vector,
          );
    reference ??= result;
    if (
      result.coverage !== 'complete' ||
      !result.hits.length ||
      result.hits.some((r) => !r.message.text.includes('Беседа ' + id + ' '))
    )
      throw Error('Нарушено покрытие или смешаны беседы');
  }
  const semantic = semanticHistoryStore(f.storage);
  function index() {
    const batch = semantic.take(scope, true, new Date().getTime() + 120000);
    if (!batch?.rows.length) throw Error('Нет новых строк индекса');
    semantic.finish(
      scope,
      batch,
      batch.rows.map(() => other),
    );
    return batch.rows.length;
  }
  const summaries = chatSummaryStore(f.storage);
  const ids = f.db
    .prepare("SELECT id FROM messages WHERE chat_id=? AND role='user' ORDER BY id LIMIT 250")
    .pluck()
    .all(key) as number[];
  function summary() {
    const rows = summaries.messages(scope, ids);
    if (rows.length !== 250) throw Error('Не удалось подготовить сводку');
    return Buffer.byteLength(JSON.stringify(rows));
  }
  return { scope, size, query, index, summary };
}
const heavy = process.env.RUN_BUSY_CHAT_CAPACITY === '1';
const sizes = process.env.BUSY_SIZE ? [Number(process.env.BUSY_SIZE)] : [10000, 300000];
const counts = process.env.BUSY_CHATS ? [Number(process.env.BUSY_CHATS)] : [1, 4];
test.skipIf(!heavy).each(sizes.flatMap((size) => counts.map((count) => ({ size, count }))))(
  'матрица $size × $count',
  async ({ size, count }) => {
    if (![10000, 300000].includes(size) || ![1, 4].includes(count))
      throw Error('Недопустимый размер');
    const rows: Observation[] = [];
    const spy = observe(rows);
    const f = await fixture({
      modelContextTokens: 32768,
      active: true,
      summaryIntervalMs: 3600000,
    });
    try {
      const scopes = [f.scope];
      for (let i = 1; i < count; i++) {
        const scope = await f.connectGroup(peer + i);
        await f.storage.chats.update(scope, { responseMode: 'active' });
        scopes.push(scope);
      }
      const start = now();
      const rooms = scopes.map((scope) => indexRoom(f, scope, size));
      const warm = now();
      for (const room of rooms) room.query();
      await recordQueueLoad({
        test: 'index',
        size,
        count,
        cpu: cpus()[0]?.model,
        ram: totalmem(),
        node: process.version,
        version: embeddingVersion,
        authors: 120,
        bytes:
          Number(f.db.pragma('page_count', { simple: true })) *
          Number(f.db.pragma('page_size', { simple: true })),
        index: warm - start,
        warm: now() - warm,
      });
      let serial = 0;
      const mode = process.env.BUSY_CONTROL ?? 'all';
      if (mode !== 'base')
        for (let iteration = 1; iteration <= 3; iteration++) {
          // Меняем порядок, чтобы холодный кэш не закрепился за одним из вариантов.
          const order = [...controls.slice(iteration - 1), ...controls.slice(0, iteration - 1)];
          for (const factor of order) {
            f.at(++serial * 360000);
            await series(f, rows, 'burst', {
              rooms,
              iteration,
              distribution: 'each',
              serial,
              factor,
            });
          }
        }
      if (mode === 'controls') return;
      for (let iteration = 1; iteration <= 3; iteration++) {
        for (const distribution of count === 1
          ? (['each'] as const)
          : (['each', 'total'] as const)) {
          for (const profile of profiles) {
            f.at(++serial * 360000);
            await series(f, rows, profile, { rooms, iteration, distribution, serial });
          }
        }
      }
    } finally {
      await f.close();
      spy.mockRestore();
    }
  },
  10800000,
);

test.each(['title', 'meaning'] as const)(
  'обращение к прошлой беседе с индексом — %s',
  async (mode) => {
    const vector = new Float32Array(384);
    vector[0] = 1;
    for (const profile of ['rare', 'burst'] as const) {
      const rows: Observation[] = [];
      const spy = observe(rows);
      const f = await fixture({
        modelContextTokens: 32768,
        historyEncoder: {
          async encode(kind, values) {
            return values.map(() => (kind === 'query' ? vector : new Float32Array(384)));
          },
        },
      });
      try {
        indexRoom(f, f.scope, 10000);
        await series(f, rows, profile, undefined, mode);
      } finally {
        await f.close();
        spy.mockRestore();
      }
    }
  },
);
