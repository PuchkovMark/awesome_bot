// Дополнение к изолированному имитатору VK, выполняется только в контейнере стенда.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
await import(new URL('./base-provider.mjs', import.meta.url).href);
const dir = '/tmp/vk-fixture/';
const firstJoin = Math.floor(Date.now() / 1000) - 600;
const { APIRequest } = await import(
  new URL('node_modules/vk-io/lib/index.mjs', 'file:///opt/awesome-bot-app/').href
);
const base = APIRequest.prototype.make;
APIRequest.prototype.make = async function () {
  const args = this.params;
  const target = Number(args.peer_id ?? args.peer_ids);
  if (this.method === 'messages.removeChatUser') {
    assert.equal(Number(args.chat_id), 4);
    assert.equal(Number(args.member_id), 75);
    appendFileSync(dir + 'actions', 'kick\n');
    writeFileSync(dir + 'joined', '0');
    return { response: 1 };
  }
  if (this.method === 'messages.delete') {
    assert.equal(target, 2000000004);
    assert.equal(Number(args.delete_for_all), 1);
    assert.ok([4, 5, 6].includes(Number(args.cmids)));
    appendFileSync(dir + 'actions', 'delete ' + args.cmids + '\n');
    return {
      response: [{ peer_id: target, conversation_message_id: Number(args.cmids), response: 1 }],
    };
  }
  const data = await base.call(this);
  // Владелец установки отсутствует в обеих группах. Создатель и администратор VK — разные люди.
  if (this.method === 'messages.getConversationMembers') {
    if (existsSync(dir + 'delay-roster'))
      await new Promise((resolve) => {
        setTimeout(resolve, 1400);
      });
    data.response.items = [
      { member_id: 76, is_admin: true, is_owner: true },
      { member_id: 77, is_admin: true },
      ...data.response.items.filter((p) => p.member_id !== 73),
    ];
    data.response.count = data.response.items.length;
  }
  if (this.method === 'messages.getConversationsById') {
    for (const item of data.response.items)
      if (item.chat_settings) item.chat_settings.owner_id = 76;
  }
  if (target !== 2000000004) return data;
  if (this.method === 'messages.getConversationsById')
    Object.assign(data.response.items[0].chat_settings.acl, {
      can_moderate: true,
      can_use_mass_mentions: true,
    });
  if (this.method === 'messages.getConversationMembers') {
    const joined = existsSync(dir + 'joined')
      ? Number(readFileSync(dir + 'joined', 'utf8'))
      : firstJoin;
    const list = data.response.items;
    if (joined) list.push({ member_id: 75, is_admin: false, can_kick: true, join_date: joined });
    const items = args.member_ids
      ? list.filter((i) => i.member_id === Number(args.member_ids))
      : list;
    return { response: { items, count: items.length } };
  }
  return data;
};
