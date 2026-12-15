import { appendFileSync } from 'node:fs';
const [, , directory, peer, cmid, text, reply, file, actor] = process.argv;
if (!text || !Number(peer) || !Number(cmid)) throw Error('DIR PEER CMID TEXT [REPLY_CMID] [file]');
const message = {
  id: Number(cmid),
  peer_id: Number(peer),
  from_id: Number(peer) >= 2000000000 ? (actor === '74' ? 74 : 73) : Number(peer),
  date: Math.floor(Date.now() / 1000),
  conversation_message_id: Number(cmid),
  text,
  out: 0,
  ...(Number(reply) && {
    reply_message: {
      peer_id: Number(peer),
      from_id: -42,
      conversation_message_id: Number(reply),
      text: 'reply',
    },
  }),
  ...(file === 'file' && {
    attachments: [
      {
        type: 'doc',
        doc: {
          id: 23,
          owner_id: 73,
          title: 'test.txt',
          ext: 'txt',
          size: 16,
          url: 'https://docs.userapi.com/test.txt',
        },
      },
    ],
  }),
};
appendFileSync(
  directory + '/pages.jsonl',
  JSON.stringify([{ type: 'message_new', group_id: 42, object: { message } }]) + '\n',
);
