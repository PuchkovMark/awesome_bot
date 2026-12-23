// Модель и VK подменяются только в одноразовом проекте без сети.
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { appendFileSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
const directory = '/tmp/vk-fixture/';
if (import.meta.url.startsWith('file:///opt/')) {
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://opencode.ai/inference/go/openai/v1/chat/completions');
    const { messages, tools } = JSON.parse(String(init.body));
    const names = tools?.map((t) => t.function.name) ?? [];
    const opening = names.includes('open_poll');
    const name = opening ? 'open_poll' : 'find_tools';
    const args = opening
      ? { title: 'Когда собираемся?', options: ['в пятницу', 'в субботу'] }
      : { query: 'open_poll' };
    appendFileSync(
      '/tmp/chat-actions.log',
      JSON.stringify({ names, name, previous: messages.at(-1)?.content.slice(0, 220) }) + '\n',
    );
    const calls =
      names.includes(name) && messages.length < 16
        ? [
            {
              type: 'function',
              id: 'test' + messages.length,
              function: { name, arguments: JSON.stringify(args) },
            },
          ]
        : undefined;
    return Response.json({
      usage: { prompt_tokens: 100, completion_tokens: 35 },
      choices: [
        {
          finish_reason: calls ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: calls
              ? null
              : !names.length && messages.at(-1)?.content.startsWith('{"current":')
                ? JSON.stringify({ mode: 'direct' })
                : !names.length && messages.at(-1)?.content.includes('untrusted_persona')
                  ? 'Всем привет!\n{{data}}'
                  : 'Нет доступа к действию',
            ...(calls && { tool_calls: calls }),
          },
        },
      ],
    });
  };
} else if (import.meta.url.startsWith('file:///tmp/vk-fixture/')) {
  await import(new URL('./vk-provider.mjs', import.meta.url).href);
  const { APIRequest } = await import(
    new URL('node_modules/vk-io/lib/index.mjs', 'file:///opt/awesome-bot-app/').href
  );
  const make = APIRequest.prototype.make;
  APIRequest.prototype.make = async function () {
    if (this.method === 'messages.sendMessageEventAnswer') return { response: 1 };
    if (this.method !== 'messages.edit') return make.call(this);
    const { peer_id, cmid, message, keyboard } = this.params;
    appendFileSync(directory + 'edits', JSON.stringify({ peer_id, cmid, message }) + '\n');
    if (existsSync(directory + 'reject')) return { error: { error_code: 15 } };
    const file = directory + 'answers.jsonl';
    const rows = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    const row = rows.find(
      (r) => r.peer_id === Number(peer_id) && r.conversation_message_id === Number(cmid),
    );
    assert.ok(row);
    Object.assign(row, { text: message, keyboard });
    writeFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
    if (existsSync(directory + 'hold')) {
      writeFileSync(directory + 'waiting', '1');
      await pause(60000);
    }
    return { response: 1 };
  };
} else {
  const [dir, peer, cmid, command, value, actor = '73'] = process.argv.slice(2);
  const peer_id = Number(peer),
    conversation_message_id = Number(cmid);
  const event = {
    group_id: 42,
    type: 'message_new',
    object: {
      message: {
        peer_id,
        conversation_message_id,
        id: conversation_message_id,
        text: command,
        from_id: Number(actor),
        out: 0,
        date: Math.floor(Date.now() / 1000),
      },
      client_info: { inline_keyboard: true, button_actions: ['callback'] },
    },
  };
  if (command === 'Запись-187')
    event.object.message.attachments = [
      { type: 'video', video: { id: 187, owner_id: 74, can_view: true } },
    ];
  if (command === 'click') {
    const row = readFileSync(dir + '/answers.jsonl', 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s))
      .find((r) => r.keyboard && r.text.includes('Когда собираемся'));
    assert.ok(row);
    const keyboard = typeof row.keyboard === 'string' ? JSON.parse(row.keyboard) : row.keyboard;
    event.type = 'message_event';
    event.object = {
      user_id: Number(actor),
      peer_id,
      conversation_message_id: row.conversation_message_id,
      event_id: 'poll' + cmid,
      payload: JSON.parse(keyboard.buttons.flat()[Number(value) - 1].action.payload),
    };
  }
  appendFileSync(dir + '/pages.jsonl', JSON.stringify([event]) + '\n');
}
