// Только тестовый проект. В производственный образ файл не попадает.
import { createHash } from 'node:crypto';
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
const sdk = new URL('node_modules/vk-io/lib/index.mjs', 'file:///opt/awesome-bot-app/');
const { APIRequest, Upload } = await import(sdk.href);
const pages = '/tmp/vk-fixture/pages.jsonl',
  answers = '/tmp/vk-fixture/answers.jsonl';
function rows(name) {
  if (!existsSync(name)) return [];
  return readFileSync(name, 'utf8')
    .split('\n')
    .slice(0, -1)
    .map((line) => JSON.parse(line));
}
function messages(id) {
  return [
    ...rows(pages)
      .flat()
      .map((item) => item.object.message),
    ...rows(answers),
  ]
    .filter((message) => message?.peer_id === id)
    .reverse();
}
const list = (items) => ({ items, count: items.length });
function respond(method, params) {
  appendFileSync('/tmp/vk-fixture/calls.jsonl', JSON.stringify({ method }) + '\n');
  const peer = Number(params.peer_ids ?? params.peer_id ?? params.user_id);
  switch (method) {
    case 'groups.getLongPollServer':
      return { ts: String(rows(pages).length), server: 'https://lp.vk.ru/test', key: 'lab' };
    case 'messages.send': {
      const sent = rows(answers);
      const duplicate = sent.find((m) => m.peer_id === peer && m.random_id === params.random_id);
      if (duplicate) return [duplicate];
      const id = 100000 + sent.length;
      const replyId =
        params.forward && JSON.parse(String(params.forward)).conversation_message_ids[0];
      const parent =
        replyId && messages(peer).find((row) => row.conversation_message_id === replyId);
      const message = {
        id,
        message_id: id,
        peer_id: peer,
        conversation_message_id: id,
        from_id: -42,
        text: params.message ?? '',
        random_id: params.random_id,
        attachment: params.attachment,
        ...(params.attachment && {
          attachments: String(params.attachment)
            .split(',')
            .map((ref) => {
              const match = /^(photo|doc|audio_message|video)(-?\d+)_(\d+)/u.exec(ref);
              if (!match) throw Error('Неизвестный формат вложения');
              return {
                type: match[1],
                [match[1]]: { owner_id: Number(match[2]), id: Number(match[3]) },
              };
            }),
        }),
        ...(params.forward && {
          reply_message: {
            conversation_message_id: replyId,
            ...(parent && { from_id: parent.from_id, date: parent.date }),
          },
        }),
        ...(params.keyboard && { keyboard: params.keyboard }),
        out: 1,
        date: Math.floor(Date.now() / 1000),
      };
      appendFileSync(answers, JSON.stringify(message) + '\n');
      if (peer === 2000000006 && message.text.includes('Ромашка-193')) {
        appendFileSync(
          '/tmp/vk-fixture/calls.jsonl',
          JSON.stringify({ method: 'news-receipt-lost' }) + '\n',
        );
        return [];
      }
      if (peer === 73 && message.text.includes('нужен выбор формата')) {
        appendFileSync(
          '/tmp/vk-fixture/calls.jsonl',
          JSON.stringify({ method: 'status-receipt-lost' }) + '\n',
        );
        return [];
      }
      return [message];
    }
    case 'docs.getMessagesUploadServer':
      if (params.type !== 'doc') throw Error('Expected document');
      return { upload_url: 'https://pu.vk.ru/fixture' };
    case 'docs.save':
      if (params.file !== 'fixture-key') throw Error('Missing upload key');
      return { type: 'doc', doc: { owner_id: -42, id: 321 } };
    case 'messages.markAsRead':
    case 'messages.setActivity':
      return 1;
    case 'messages.isMessagesFromGroupAllowed':
      return { is_allowed: 1 };
    case 'messages.getConversationMembers':
      return list([
        { member_id: 73, is_admin: true, is_owner: true },
        { member_id: 74 },
        { member_id: -42, is_admin: true },
      ]);
    case 'messages.getConversationsById':
      return list([
        {
          peer: { id: peer, type: peer >= 2000000000 ? 'chat' : 'user' },
          chat_settings: { state: 'in', owner_id: 73, acl: {} },
          can_write: { allowed: true },
        },
      ]);
    case 'messages.getByConversationMessageId': {
      const ids = String(params.conversation_message_ids ?? params.conversation_message_id)
        .split(',')
        .map(Number);
      return list(messages(peer).filter((m) => ids.includes(m.conversation_message_id)));
    }
    case 'messages.getHistory':
      return list(messages(peer).slice(0, Number(params.count ?? 20)));
    case 'users.get':
      return String(params.user_ids)
        .split(',')
        .map((id) => ({ id: Number(id), first_name: 'Тест', last_name: id }));
    default:
      throw Error('Unsupported VK method');
  }
}
APIRequest.prototype.make = async function () {
  return { response: respond(this.method, this.params) };
};
Upload.prototype.messageDocument = async ({ peer_id, title, source }) => {
  if (title !== 'stand-189.pptx' && title !== 'stand-189.pdf') return 'doc-42_321';
  const id = title === 'stand-189.pptx' ? 1891 : 1892;
  if (source.filename !== title || !Buffer.isBuffer(source.value)) throw Error('document-source');
  appendFileSync(
    '/tmp/vk-fixture/calls.jsonl',
    JSON.stringify({
      method: 'private-document-189',
      peer: Number(peer_id),
      id,
      name: title,
      type: source.contentType,
      size: source.value.length,
      hash: createHash('sha256').update(source.value).digest('hex'),
    }) + '\n',
  );
  return 'doc-42_' + id;
};
Upload.prototype.messagePhoto = async () => 'photo-42_322';
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.href === 'https://pu.vk.ru/fixture') {
    const request = new Request(input, init);
    const form = await request.formData();
    if (
      request.method !== 'POST' ||
      form.getAll('file').length !== 1 ||
      !(form.get('file') instanceof File)
    )
      throw Error('Expected multipart document');
    return Response.json({ file: 'fixture-key' });
  }
  if (url.href === 'https://docs.userapi.com/test.txt')
    return new Response('document-fixture', { headers: { 'content-type': 'text/plain' } });
  if (url.origin !== 'https://lp.vk.ru' || url.pathname !== '/test')
    throw Error('Network disabled in fixture');
  const i = Number(url.searchParams.get('ts'));
  const updates = rows(pages)[i] ?? [];
  if (!updates.length) await pause(120, undefined, { signal: init?.signal });
  return Response.json({ updates, ts: String(i + (updates.length ? 1 : 0)) });
};
