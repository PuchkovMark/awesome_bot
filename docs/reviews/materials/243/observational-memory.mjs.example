// Запуск в пустом временном каталоге по инструкции из исследования №243.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { Agent } from '@mastra/core/agent';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';

globalThis.fetch = async () => {
  throw Error('offline');
};
const mode = process.argv[2];
assert.ok(['small', 'large', 'write', 'read'].includes(mode));
const auto = mode === 'small' || mode === 'large';
const file = 'pilot-' + (auto ? mode : 'manual') + '.sqlite';
assert.equal(existsSync(file), mode === 'read');
const scope = { threadId: 'test-thread', resourceId: 'test-chat' };
const note = 'Ира принесёт ключ, проектор отменён.';
const calls = [];
const usage = { inputTokens: 100, outputTokens: 24, totalTokens: 124 };
// Стенд проверяет маршрут и сохранение заранее известной строки. Токены условные.
const model = {
  specificationVersion: 'v2',
  provider: 'offline-local',
  modelId: 'control-local',
  supportedUrls: {},
  async doGenerate({ prompt }) {
    calls.push({ role: 'answer', receivedNote: JSON.stringify(prompt).includes(note) });
    return {
      content: [{ type: 'text', text: 'Готово.' }],
      finishReason: 'stop',
      usage,
      warnings: [],
    };
  },
  async doStream({ prompt }) {
    assert.ok(JSON.stringify(prompt).includes('проектор'));
    calls.push({ role: 'observe' });
    const delta = '<observations>\nDate: Dec 24, 2026\n* 🔴 (10:00) ' + note + '\n</observations>';
    const id = 'note';
    return {
      stream: new ReadableStream({
        start(output) {
          output.enqueue({ type: 'stream-start', warnings: [] });
          output.enqueue({ type: 'text-start', id });
          output.enqueue({ type: 'text-delta', id, delta });
          output.enqueue({ type: 'text-end', id });
          output.enqueue({ type: 'finish', finishReason: 'stop', usage });
          output.close();
        },
      }),
    };
  },
};
const storage = new LibSQLStore({ id: 'pilot', url: 'file:./' + file });
await storage.init();
const memory = new Memory({
  storage,
  options: {
    observationalMemory: auto
      ? true
      : {
          observation: { model, bufferTokens: false, observeAttachments: false },
          reflection: { model },
        },
  },
});
const report = { mode, calls };
try {
  const om = await memory.omEngine;
  const stored = async () =>
    !!(await om.getObservations(scope.threadId, scope.resourceId))?.includes(note);
  if (mode === 'read') {
    report.reopened = await stored();
    report.otherThread = !!(await om.getObservations('other', scope.resourceId));
    const store = await storage.getStore('memory');
    const ids = async () =>
      (await store.listMessages({ threadId: scope.threadId, perPage: false })).messages.map(
        (m) => m.id,
      );
    report.before = (await ids()).length;
    await memory.deleteMessages(['msg-2']);
    const after = await ids();
    assert(!after.includes('msg-2'));
    report.after = after.length;
    report.noteAfterSourceDeletion = await stored();
    await memory.deleteThread(scope.threadId);
    report.noteAfterThreadDeletion = await stored();
  } else {
    await memory.createThread({ ...scope, title: 'Синтетическая группа' });
    const lines = [
      'Ира №1. Принесу проектор и ключ.',
      'Ира №2. Я принесу экран.',
      'Ира №1. Не смогу принести проектор.',
      'Ира №2. Встреча в 19:45, зал Б.',
    ];
    const start = Date.now() - 200000;
    const messages = Array.from({ length: mode === 'large' ? 160 : 4 }, (_, i) => {
      const text =
        lines[i % 4] +
        (mode === 'large' ? 'Синтетическая строка для проверки памяти. '.repeat(42) : '');
      return {
        id: 'msg-' + i,
        ...scope,
        role: 'user',
        type: 'text',
        createdAt: new Date(start + i * 1000),
        content: { format: 2, parts: [{ type: 'text', text }] },
      };
    });
    await memory.saveMessages({ messages });
    report.messages = messages.length;
    if (auto) {
      const agent = new Agent({
        id: 'mock',
        name: 'test',
        instructions: 'Прочитай переписку',
        model,
        memory,
      });
      const result = await agent.generate('Как договорились?', {
        memory: { thread: scope.threadId, resource: scope.resourceId },
        maxSteps: 1,
      });
      assert.equal(result.text, 'Готово.');
      report.stored = await stored();
      assert.equal(report.stored, mode === 'large');
      assert.equal(calls.at(-1).receivedNote, report.stored);
    } else {
      await om.observe(scope);
      report.defaultCalls = calls.length;
      await om.observe({ ...scope, force: true });
      report.forcedCalls = calls.length;
      assert(await stored());
      await om.observe({ ...scope, force: true });
      report.repeatedCalls = calls.length;
    }
  }
  console.log(JSON.stringify(report));
} finally {
  await storage.close();
}
