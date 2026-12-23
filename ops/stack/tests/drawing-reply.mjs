// Ответ с теми же автором, номером и временем, которые вернул учебный VK.
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
const [directory, peer, reply] = process.argv.slice(2);
assert.match(directory, /^\/tmp\/penek182-[A-Za-z0-9]{8}\/vk-fixture$/u);
const parent = readFileSync(directory + '/answers.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
  .find((m) => m.peer_id === Number(peer) && m.conversation_message_id === Number(reply));
assert.equal(parent.from_id, -42);
assert.equal(parent.attachments[0].type, 'photo');
const message = {
  id: 200003,
  conversation_message_id: 200003,
  date: Math.floor(Date.now() / 1000),
  peer_id: Number(peer),
  from_id: 73,
  text: '/анкета фото',
  out: 0,
  reply_message: parent,
};
appendFileSync(
  directory + '/pages.jsonl',
  JSON.stringify([{ type: 'message_new', group_id: 42, object: { message } }]) + '\n',
);
