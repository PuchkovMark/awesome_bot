// Запуск из корня после npm run build. Все базы в памяти, сетевых клиентов нет.
// Модель на подмене переносит только маркеры. Число обращений и их вход
// измеряются приложением, остальные части модели и квитанций заданы сценарием.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const load = (name) => import(process.cwd() + '/dist/' + name + '.js');
const { openStorage } = await load('storage/index');
const { lifecycleBackend } = await load('storage/lifecycle-store');
const { chatSummaryStore } = await load('storage/chat-summary-store');
const { summaryEngine } = await load('core/chat-summaries/worker');
const { recap } = await load('core/chat-summaries/recap');
const { localDay } = await load('core/chat-summaries/calendar');
const { SummaryFailure } = await load('core/chat-summaries/compress');
const { estimateRequestInput } = await load('core/context/budget');
const { hy4RecapWindow } = await load('app/auxiliary-input-meter');
const { prepareRequest } = await load('llm/validation');
const countHy4 = process.argv.includes('--201')
  ? await (await load('llm/hy4-input')).loadHy4Counter()
  : undefined;
const timezone = 'Europe/Moscow';
const day = localDay(Date.UTC(2026, 11, 15, 10), timezone);
const results = [];
async function scenario(label, limit = 8000, remember = false, fragmentSize = 250) {
  const adaptive = label.startsWith('adaptive');
  const profile = adaptive
    ? {
        ...(await hy4RecapWindow()),
        maxInput: limit,
        remaining: () => 1_500_000,
        reused: () => {
          hits++;
        },
      }
    : undefined;
  const db = await openStorage(':memory:');
  const chatId = 'vk:2000000042';
  const life = lifecycleBackend(db);
  const scope = life.apply(life.begin(chatId), { confidence: 'confirmed', bot: 'present' }).scope;
  await db.chats.create(scope, {
    enabled: true,
    createdAt: day.from - 86400000,
    timezone,
    responseMode: 'normal',
  });
  const store = chatSummaryStore(db, 'recap'),
    engine = summaryEngine(store, fragmentSize);
  let n = 0,
    cutoff,
    broken = 0,
    attempt = 0,
    rows = [],
    hits = 0;
  // Только для варианта cache и только на время одного испытания на одном чате.
  const saved = new Map();
  const add = async (m) => {
    while (n < m) {
      n++;
      const marker = [1, 126, 227, 250, 750, 1499].includes(n) ? ' Факт' + n : '';
      cutoff = (
        await db.messages.append(scope, {
          chatId,
          userId: 'vk:2',
          authorName: 'Ира',
          role: 'user',
          messageId: String(n),
          text: 'Строка ' + n + '. Я сверила цены на билеты, остались вопросы к маршруту.' + marker,
          timestamp: day.from + n * 200,
        })
      ).id;
    }
  };
  const pass = async (name, choice = 'today', fail = 0) => {
    const run = {
      scope,
      cutoff,
      current: () => true,
      ...(profile && { adaptive: profile }),
      compression: {
        sessionId: 'example',
        signal: new AbortController().signal,
        inputLimit: limit,
        outputLimit: 4096,
        async invoke(q) {
          const key = createHash('sha256')
            .update(q.system + q.messages[0].text)
            .digest('hex');
          if (remember && saved.has(key)) {
            hits++;
            return saved.get(key);
          }
          const data = JSON.parse(q.messages[0].text);
          if (profile) assert.equal(q.reasoningEffort, 'none');
          const cost = profile ? profile.measure(q).input : estimateRequestInput(q);
          assert.ok(cost <= limit);
          const raw = !!data.rows?.length;
          const body = prepareRequest(q, 'hy4-flash').body;
          const sample = {
            cost,
            raw,
            key,
            rawCount: data.rows?.length ?? 0,
            wireBytes: Buffer.byteLength(body),
            estimatedHy4: countHy4?.(body),
          };
          rows.push(sample);
          if (fail && raw && ++attempt === fail) {
            broken++;
            throw new SummaryFailure('unavailable');
          }
          // Сами маркеры и все строки искусственные. Проверяется передача материала.
          const markers = [...new Set(q.messages[0].text.match(/Факт\d+/gu) ?? [])];
          const res = {
            kind: 'complete',
            text:
              'Обсудили цены на билеты, вопросы к маршруту остались открыты. ' + markers.join(' '),
            usage: { input: 1, output: 1 },
          };
          if (profile) {
            const facts = [];
            for (const [i, , , line] of data.rows) {
              const marker = line.match(/Факт\d+/u)?.[0];
              if (marker) facts.push([marker, i]);
            }
            res.text = JSON.stringify({ text: res.text, facts });
          }
          sample.outputBytes = Buffer.byteLength(res.text);
          if (remember) saved.set(key, res);
          return res;
        },
      },
    };
    const first = rows.length,
      before = hits;
    const started = performance.now();
    let text, sources;
    try {
      if (choice === 'request') {
        const reply = await recap(engine, store, { ...run, beforeRaw: async () => {} }, day);
        text = reply.text;
        sources = reply.ids.length;
        if (!fail) assert.equal(sources, n);
        for (const mark of [1, 126, 227, 250, 750, 1499])
          if (mark <= n && !fail) assert.ok(text.includes('Факт' + mark));
      } else
        await engine.maintain(
          run,
          day.from,
          choice === 'closed' ? day.to + 100 : day.from + 5000000,
          timezone,
        );
    } catch (e) {
      if (!fail || e.reason !== 'unavailable') throw e;
    }
    const batch = rows.slice(first);
    const counts = life.transaction(scope, (d) =>
      d
        .prepare(
          'SELECT level,count(*) n FROM chat_summaries WHERE text IS NOT NULL GROUP BY level',
        )
        .all(),
    );
    results.push({
      fragmentSize,
      label,
      limit,
      n,
      name,
      requests: batch.length,
      primary: batch.filter((x) => x.raw).length,
      ...(process.argv.includes('--201') && {
        rawCount: batch.reduce((sum, x) => sum + x.rawCount, 0),
        wireBytes: batch.reduce((sum, x) => sum + x.wireBytes, 0),
        estimatedHy4: countHy4 ? batch.reduce((sum, x) => sum + x.estimatedHy4, 0) : null,
        mockMs: Math.round(performance.now() - started),
        mockOutputBytes: batch.reduce((sum, x) => sum + (x.outputBytes ?? 0), 0),
        mockFinalBytes: text ? Buffer.byteLength(text) : null,
      }),
      input: batch.reduce((s, x) => s + x.cost, 0),
      reused: hits - before,
      repeated: batch.filter((x) => rows.slice(0, first).some((y) => y.key === x.key)).length,
      state: Object.fromEntries(counts.map((r) => [r.level, r.n])),
      ...(text ? { sources } : {}),
    });
  };
  try {
    if (label === 'adaptive-recovery') {
      await add(1430);
      await pass('break', 'request', 3);
      assert.equal(broken, 1);
      await pass('resume', 'request');
      assert.equal(results.at(-1).repeated, 1);
    } else if (adaptive || label === 'baseline') {
      const size = label === 'adaptive-dense' ? 1430 : 1500;
      await add(size);
      await pass('first', 'request');
      await pass('same', 'request');
      await add(size + 20);
      await pass('add20', 'request');
      await add(size + 21);
      await pass('add1', 'request');
      await pass('same-again', 'request');
      if (adaptive) {
        assert.deepEqual(
          results.slice(-5).map((row) => row.requests),
          [1, 0, 1, 1, 0],
        );
        assert.deepEqual(
          results.slice(-5).map((row) => row.rawCount),
          [size, 0, 20, 1, 0],
        );
      }
    } else if (label === 'cadence') {
      await add(227);
      await pass('open-227');
      await add(249);
      await pass('open-249');
      assert.equal(rows.length, 0);
      await add(250);
      await pass('open-250');
      await pass('second-tick');
      await add(270);
      await pass('open-270');
      await pass('request-270', 'request');
      await pass('same-270', 'request');
      await add(271);
      await pass('request-271', 'request');
      await pass('next-day', 'closed');
      await pass('next-day-again', 'closed');
    } else if (label === 'night') {
      await add(227);
      await pass('before');
      assert.equal(rows.length, 0);
      await pass('midnight', 'closed');
      assert.ok(rows.length > 0);
      await pass('midnight-query', 'request');
      await pass('night-repeat', 'closed');
    } else if (label === 'manual') {
      await add(227);
      await pass('before');
      assert.equal(rows.length, 0);
      await pass('immediate', 'request');
      assert.ok(rows.length > 0);
      await pass('same-partial', 'request');
      await pass('midnight', 'closed');
    } else if (label === 'failure' || label === 'cache') {
      await add(250);
      await pass('break', 'today', 3);
      assert.equal(broken, 1);
      await pass('resume');
      await pass('verified', 'request');
    } else {
      await add(1500);
      await pass('closed', 'closed');
      await pass('request', 'request');
      await pass('repeat', 'closed');
    }
  } finally {
    await db.close();
  }
}
if (process.argv.includes('--201')) {
  for (const [size, limit] of [
    [250, 8000],
    [250, 48000],
    [1500, 256000],
  ]) {
    await scenario('baseline', limit, false, size);
  }
  await scenario('adaptive', 983040);
  await scenario('adaptive-dense', 983040);
  await scenario('adaptive-recovery', 48000);
} else if (process.argv.includes('--larger')) {
  for (const count of [250, 500, 1500])
    for (const limit of [8000, 16000, 24000, 32000, 48000, 64000, 96000])
      await scenario('larger', limit, false, count);
} else {
  await scenario('night');
  await scenario('manual');
  await scenario('cadence');
  await scenario('failure');
  await scenario('cache', 8000, true);
  for (const size of [8000, 16000, 24000]) await scenario('batch', size);
  for (const size of [125, 500, 750, 1500]) await scenario('threshold', 8000, false, size);
}
console.log(JSON.stringify(results, null, 2));
