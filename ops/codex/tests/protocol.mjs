import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture.mjs';
test('Один App Server, два клиента и тот же открытый диалог', async (t) => {
  const { client, workspace, requests } = await fixture(t);
  const desktop = await client(),
    owner = await client();
  const { thread } = await desktop.call('thread/start', {
    cwd: workspace,
    approvalPolicy: 'never',
    sandbox: 'read-only',
  });
  await desktop.call('turn/start', {
    threadId: thread.id,
    input: [{ type: 'text', text: 'Привет' }],
  });
  await desktop.wait('turn/completed', thread.id);
  desktop.log.length = 0;
  await owner.call('thread/resume', { threadId: thread.id });
  await desktop.call('turn/start', {
    threadId: thread.id,
    input: [{ type: 'text', text: 'Задай вопрос' }],
    collaborationMode: {
      mode: 'plan',
      settings: { model: 'gpt-5.4', developer_instructions: null, reasoning_effort: null },
    },
  });
  const req = await owner.wait('item/tool/requestUserInput', thread.id);
  owner.answer(req.id, { answers: { continue: { answers: ['Продолжай'] } } });
  const result = await desktop.wait('turn/completed', thread.id);
  assert.equal(result.params.turn.status, 'completed');
  assert.ok(
    requests.some((r) =>
      r.input.some(
        (i) => i.type === 'function_call_output' && JSON.stringify(i).includes('Продолжай'),
      ),
    ),
  );
});
