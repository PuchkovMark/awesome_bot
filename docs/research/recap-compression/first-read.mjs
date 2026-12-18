// Запуск из корня после npm run build. Только вымышленные сообщения и сохранённые ответы.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.fetch = () => {
  throw Error('Этот опыт воспроизводится без сети');
};
const load = (name) => import(process.cwd() + '/dist/' + name + '.js');
const read = (name) =>
  JSON.parse(
    readFileSync(new URL('../../reviews/materials/201/' + name + '.json', import.meta.url)),
  );
const sha = (s) => createHash('sha256').update(s).digest('hex');
const { recapContext } = await load('core/chat-summaries/context');
const { localDay } = await load('core/chat-summaries/calendar');
const { hy4RecapWindow } = await load('app/auxiliary-input-meter');
const { prepareRequest } = await load('llm/validation');
const { recapReport } = await load('evals/chat-summaries');
const profile = await hy4RecapWindow();
const day = localDay(Date.UTC(2026, 11, 15, 10), 'Europe/Moscow');
const corpus = read('messages');
const { corpusHash, calls, maxOutput, limitInput } = read('first-read');
assert.equal(sha(JSON.stringify(corpus)), corpusHash);
assert.equal(maxOutput, 4096);
assert.equal(limitInput, 60_000);
assert.equal(calls.length, 6);

function scenario(week) {
  const lines = corpus.slice(0, week ? 271 : 250);
  const items = lines.map(([id, author, text, reply]) => ({
    row: {
      id,
      author,
      text,
      reply: reply || null,
      timestamp: day.from + (week ? (id - 1) * 36 : 480 + 2 * id) * 60_000,
    },
  }));
  const period = {
    from: items[0].row.timestamp,
    to: items.at(-1).row.timestamp + 1,
    timezone: day.timezone,
  };
  // Первое чтение целого периода без уже подготовленных заметок и без обращения к БД.
  const ctx = recapContext(
    null,
    {
      cutoff: items.length,
      adaptive: { ...profile, maxOutput, remaining: () => 1_500_000 },
      current: () => true,
      compression: { sessionId: 'penek201-controls', signal: new AbortController().signal },
    },
    period,
    items.map(({ row }) => row.id),
  );
  const prepared = ctx.prepare(items);
  assert.ok(prepared.fits);
  const wire = JSON.parse(prepareRequest(prepared.request, profile.model).body);
  assert.equal(wire.max_tokens, maxOutput);
  assert.equal(wire.reasoning_effort, 'none');
  const data = JSON.parse(wire.messages[1].content);
  assert.deepEqual(
    data.rows.map(([n, , author, text, reply]) => [n, author, text, reply]),
    lines,
  );
  assert.equal(data.dates.length, week ? 7 : 1);
  return {
    wire,
    prepared,
    estimate: profile.estimate(prepared.request),
    sourceCount: items.length,
    sourceBytes: lines.reduce((n, line) => n + Buffer.byteLength(line[2]), 0),
  };
}
const scenarios = { fragment: scenario(false), week: scenario(true) };
const labels = { haiku: 'haiku', 'haiku-low': 'haiku-minimal', hy4: 'hy4-flash' };
const samples = calls.map((call, i) => {
  const { id, mode, model, test, receipt, response, verification } = call;
  assert.equal(id, i + 1);
  assert.equal(mode, Object.keys(labels)[Math.floor(i / 2)]);
  assert.equal(test, i % 2 ? 'week' : 'fragment');
  const { wire, prepared, estimate, sourceCount, sourceBytes } = scenarios[test];
  const [systemMessage, user] = wire.messages;
  const system = systemMessage.content;
  const hy4 = mode === 'hy4';
  const payload = hy4
    ? wire
    : {
        model,
        system,
        messages: [user],
        max_tokens: maxOutput,
        ...(mode === 'haiku-low' && { output_config: { effort: 'low' } }),
      };
  assert.equal(sha(system + '\n' + user.content), call.contentHash);
  assert.equal(sha(JSON.stringify(payload)), call.wireHash);
  assert.equal(sha(response), call.responseHash);
  assert.equal(call.status, 200);
  assert.equal(model, hy4 ? profile.model : 'claude-haiku-5-5');
  assert.equal(receipt.returned, model);
  assert.equal(receipt.billing, 'go');
  assert.equal(receipt.finish, hy4 ? 'stop' : 'end_turn');
  assert.equal(receipt.prompt, receipt.tokens.input);
  assert.equal(receipt.completion, receipt.tokens.output);
  assert.ok(receipt.completion > 0 && receipt.completion <= maxOutput);
  assert.equal(receipt.tokens.cache_read, 0);
  if (hy4) {
    assert.equal(receipt.reasoning, 0);
    assert.equal(estimate, receipt.prompt);
  }
  // Пригодность и размер проверяет штатный обработчик. Оценка смысла в архиве ручная.
  let resultBytes = 0;
  if (id === 5) {
    assert.throws(() => JSON.parse(response), SyntaxError);
    assert.throws(() => prepared.resolve(response), /unavailable/);
  } else {
    const draft = prepared.resolve(response);
    assert.equal(draft.facts.length, verification.facts);
    resultBytes = Buffer.byteLength(draft.text);
    if (id === 6) {
      const [wrong] = draft.facts.find(([, ...refs]) => refs.length === 1 && refs[0] === 45);
      assert.match(corpus[44][2], /Диксит/u);
      assert.match(wrong, /Микромир/u);
    }
  }
  assert.equal(resultBytes, verification.bytes);
  return {
    mode: labels[mode],
    period: test,
    sourceCount,
    sourceBytes,
    resultBytes,
    complete: resultBytes > 0,
    missingFacts: verification.issues,
    elapsedMs: call.elapsedMs,
    attempts: [{ input: receipt.prompt, output: receipt.completion }],
  };
});
const { rows, latency } = recapReport(samples, 'provider');
const sum = (field) => calls.reduce((n, c) => n + c.receipt[field], 0);
const input = sum('prompt'),
  output = sum('completion'),
  reasoning = sum('reasoning');
assert.deepEqual([input, output, reasoning], [54559, 10370, 6574]);
assert.ok(input <= limitInput);
assert.deepEqual(
  rows.map((r) => r.ratio !== null),
  [true, false, false, true, false, false],
);
for (const [i, r] of rows.entries()) {
  if (r.ratio === null) assert.equal(r.usdPerThousand, null);
  else
    assert.ok(
      Math.abs((r.usdPerThousand * r.sourceCount) / 1000 - calls[i].receipt.listCost) < 1e-10,
    );
}
console.log(
  JSON.stringify({ input, output, reasoning, listCost: sum('listCost'), rows, latency }, null, 2),
);
