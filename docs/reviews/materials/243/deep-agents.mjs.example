// Два процесса Node.js работают с одним временным файлом SQLite.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { Command } from '@langchain/langgraph';
import { createDeepAgent } from 'deepagents';
import { z } from 'zod';

globalThis.fetch = async () => {
  throw new Error('offline');
};
const mode = process.argv[2];
assert.ok(['pause', 'resume'].includes(mode));
const file = 'pilot-task.sqlite';
assert.equal(existsSync(file), mode === 'resume');
const call = (name, part) =>
  new AIMessage({
    content: '',
    tool_calls: [{ name, args: { part }, id: 'step-' + part, type: 'tool_call' }],
  });
const responses =
  mode === 'pause' ? [call('read_part', 1), call('final_part', 2)] : [new AIMessage('Готово.')];
class LocalModel extends BaseChatModel {
  _llmType() {
    return 'synthetic';
  }
  bindTools() {
    return this;
  }
  async _generate() {
    const message = responses.shift();
    assert.ok(message);
    return { generations: [{ message, text: message.content }] };
  }
}

const db = new Database(file);
try {
  const checkpointer = new SqliteSaver(db);
  db.exec('CREATE TABLE IF NOT EXISTS effects(part INTEGER)');
  const state = () => db.prepare('SELECT part FROM effects ORDER BY rowid').pluck().all();
  const work = (name) =>
    tool(
      async ({ part }) => {
        db.prepare('INSERT INTO effects VALUES(?)').run(part);
        return 'Прочитана часть ' + part;
      },
      {
        name,
        description: 'Прочитать часть тестового диалога',
        schema: z.object({ part: z.number().int() }),
      },
    );
  const agent = createDeepAgent({
    name: 'long-job',
    model: new LocalModel({}),
    tools: [work('read_part'), work('final_part')],
    checkpointer,
    interruptOn: { final_part: true },
  });
  const config = { configurable: { thread_id: 'test-chat-gen1-job1' }, recursionLimit: 20 };
  const report = { mode, before: state() };
  if (mode === 'pause') {
    const out = await agent.invoke({ messages: [new HumanMessage('Собери две части')] }, config);
    report.stopped = !!out.__interrupt__?.length;
    report.foreignEmpty = !(await checkpointer.getTuple({ configurable: { thread_id: 'other' } }));
    assert.ok(report.stopped && report.foreignEmpty);
    assert.deepEqual(state(), [1]);
  } else {
    const data = await agent.getState(config);
    report.restored = !!data.next?.length;
    assert.ok(report.restored);
    const out = await agent.invoke(
      new Command({ resume: { decisions: [{ type: 'approve' }] } }),
      config,
    );
    report.completed = out.messages.at(-1).content === 'Готово.';
    assert.ok(report.completed);
    assert.deepEqual(state(), [1, 2]);
  }
  console.log(JSON.stringify({ ...report, after: state() }));
} finally {
  db.close();
}
