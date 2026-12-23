// Используется с процедурами входа из cabinet-controls.mjs и его учебными участниками.
/* global assert, browserFor, call, phase */
const owner = browserFor('vk:73');
const scopes = await call({ operation: 'chats' }, owner);
assert.equal(scopes.status, 200);
const target = (await scopes.json()).chats.find((c) => c.chatId === 'vk:2000000004');
const scope = { chatId: target.chatId, generation: target.generation, period: 'today' };
const request = { operation: 'local_report', section: 'tokens', ...scope };
if (phase === 'revoked') {
  assert.equal((await call(request)).status, 403);
} else {
  const own = await call({ operation: 'report', ...scope }, owner);
  assert.equal(own.status, 200);
  const report = await own.json();
  assert.ok(report.purposes?.rows.length);
  const local = await call(request);
  assert.equal(local.status, 200);
  const body = (await local.json()).report;
  assert.deepEqual(body.purposes, report.purposes);
  for (const key of ['input', 'output', 'unknownInput', 'unknownOutput']) {
    assert.equal(
      String(body.purposes.rows.reduce((v, r) => v + BigInt(r[key]), 0n)),
      report.total.tokens[key],
    );
  }
  assert.doesNotMatch(
    JSON.stringify(body.purposes),
    /vk:|пятницу|маяк|tool_calls|prompt|job_id|access_key/iu,
  );
  assert.equal((await call({ ...request, chatId: 'vk:2000000005' })).status, 403);
  assert.equal((await call(request, browserFor('vk:75'))).status, 403);
}
