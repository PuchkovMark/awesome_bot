// После npm run build. Все ответы взяты из квитанций, сеть запрещена.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.fetch = () => {
  throw Error('Только локальное воспроизведение');
};
const load = (name) => import(process.cwd() + '/dist/' + name + '.js');
const read = (name) =>
  JSON.parse(
    readFileSync(new URL('../../reviews/materials/201/' + name + '.json', import.meta.url)),
  );
const hash = (text) => createHash('sha256').update(text).digest('hex');
const { openStorage } = await load('storage/index');
const { lifecycleBackend } = await load('storage/lifecycle-store');
const { chatSummaryStore } = await load('storage/chat-summary-store');
const { summaryEngine } = await load('core/chat-summaries/worker');
const { localDay } = await load('core/chat-summaries/calendar');
const { recap } = await load('core/chat-summaries/recap');
const { recapFormat, recapDraft } = await load('core/chat-summaries/context');
const { prepareRequest } = await load('llm/validation');
const { hy4RecapWindow } = await load('app/auxiliary-input-meter');
const profile = await hy4RecapWindow();

const rows = read('messages');
const { calls, corpusHash, model, effort, maxOutput, verification } = read('hy4-updates');
assert.equal(hash(JSON.stringify(rows)), corpusHash);
assert.equal(effort, profile.reasoningEffort);
assert.equal(model, profile.model);
assert.equal(calls.length, 6);
for (const [i, call] of calls.entries()) {
  const { receipt } = call;
  assert.equal(call.id, 14 + i);
  assert.equal(receipt.returnedModel, model);
  assert.equal(receipt.billing, 'go');
  assert.equal(receipt.finish, 'stop');
  assert.equal(receipt.reasoning, 0);
  assert.equal(receipt.prompt, call.estimate);
  assert.ok(receipt.completion > 0 && receipt.completion <= maxOutput);
}
const sumInput = (items) => items.reduce((n, c) => n + c.receipt.prompt, 0);
const initial = sumInput(read('receipts').calls) + sumInput(calls.slice(0, 2));
const extra = sumInput(calls.slice(2));
assert.equal(initial, 48644);
assert.equal(extra, 6234);

// В старом ответе ссылки на новые факты вели к посторонним записям.
const old = JSON.parse(calls[1].response);
assert.deepEqual(
  old.changes.filter(([, i, row]) => !old.facts[i - 1].slice(1).includes(row)).map((x) => x[2]),
  [251, 266],
);
assert.throws(
  () =>
    recapDraft(
      calls[3].response,
      rows.map(([id]) => id),
    ),
  /unavailable/,
);

// В варианте с именованными полями заново отправлялись только обновления 18 и 19.
// В SQLite восстанавливаем тот же исходный результат 14 без переписывания фактов.
const [seed, add20, add1] = [calls[0], calls[4], calls[5]];
const timezone = 'Europe/Moscow',
  chatId = 'vk:2000000042';
const period = localDay(Date.UTC(2026, 11, 15, 10), timezone);
const people = [...new Set(rows.map((m) => m[1]))];
const db = await openStorage(':memory:');
try {
  const life = lifecycleBackend(db);
  const scope = life.apply(life.begin(chatId), { confidence: 'confirmed', bot: 'present' }).scope;
  await db.chats.create(scope, {
    enabled: true,
    createdAt: period.from - 86400000,
    timezone,
    responseMode: 'normal',
  });
  const store = chatSummaryStore(db, 'recap');
  const engine = summaryEngine(store, 250);
  const queue = [seed, add20, add1];
  let cutoff,
    n = 0;
  assert.deepEqual(
    verification.map((x) => x.target),
    [250, 250, 270, 271, 271],
  );
  for (const expected of verification) {
    const before = queue.length;
    const { target } = expected;
    while (n < target) {
      const [id, authorName, text, reply] = rows[n++];
      cutoff = (
        await db.messages.append(scope, {
          chatId,
          authorName,
          text,
          messageId: String(id),
          role: 'user',
          userId: 'vk:' + (100 + people.indexOf(authorName)),
          timestamp: period.from + (480 + 2 * n) * 60000,
          ...(reply ? { replyToMessageId: String(reply) } : {}),
        })
      ).id;
    }
    const result = await recap(
      engine,
      store,
      {
        scope,
        cutoff,
        current: () => true,
        beforeRaw: async () => {},
        adaptive: { ...profile, maxInput: 48000, maxOutput, remaining: () => 1500000 },
        compression: {
          sessionId: 'offline',
          signal: new AbortController().signal,
          inputLimit: 48000,
          outputLimit: maxOutput,
          async invoke(request, current, meta) {
            const call = queue.shift();
            assert.ok(call && current() && !meta.retry && !expected.cached);
            assert.equal(call.target, target);
            const input = JSON.parse(request.messages[0].text);
            assert.equal(input.rows.length, call.rows);
            if (call !== seed) {
              assert.ok(input.rows.every(([id]) => id > 250));
              assert.equal(hash(prepareRequest(request, model).body), call.inputHash);
              assert.equal(profile.estimate(request), call.receipt.prompt);
              assert.deepEqual(
                input.questions.map(([id]) => id),
                call.questions,
              );
            }
            meta.sent();
            return {
              kind: 'complete',
              text: call.response,
              usage: { input: call.receipt.prompt, output: call.receipt.completion },
            };
          },
        },
      },
      period,
    );
    assert.equal(result.ids.length, target);
    assert.equal(expected.read, target);
    assert.equal(before - queue.length, expected.cached ? 0 : 1);
    assert.equal(hash(result.text), expected.digest);
    assert.equal(Buffer.byteLength(result.text), expected.bytes);
    const facts = store.coverage(scope, period, cutoff, result.ids, recapFormat)[0].facts;
    assert.equal(facts.length, expected.facts);
    const check = (pattern, refs) => {
      const line = facts.find(([label]) => pattern.test(label));
      assert.ok(line && result.text.includes(line[0]), String(pattern));
      assert.deepEqual(line.slice(1), refs);
    };
    check(/21 декабря/, [192]);
    check(/19:30/, [144]);
    check(/зал Б/, [125]);
    check(/4300/, [58, 208]);
    check(/оплатил целиком/, [231, 232]);
    if (target >= 270) {
      check(/Вера согласилась принести проектор/, [220, 251]);
      check(/общую пиццу не заказывать/, [68, 250, 261]);
      check(/чай и стаканчики.*чёрный и зелёный/, [162, 266]);
      check(/два маркера.*в рюкзаке/, [31, 32, 270]);
      assert.doesNotMatch(result.text, /Ответа на вопрос о проекторе не было/);
    }
    if (target === 271) {
      check(/ключ принесёт Денис/, [12, 271]);
      assert.doesNotMatch(result.text, /Ира обязалась принести ключ/);
    }
    if (target === 270)
      assert.ok(
        !facts.some(([, ...refs]) => refs.includes(256)),
        'Изменился известный пропуск уточнения Иры',
      );
  }
  assert.equal(queue.length, 0);
  console.log(
    JSON.stringify({
      initial,
      extra,
      updates: [add20.id, add1.id],
      covered: n,
      unchangedRepeats: 2,
      missingAt270: [256],
    }),
  );
} finally {
  await db.close();
}
