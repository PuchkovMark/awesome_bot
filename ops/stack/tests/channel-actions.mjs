// Только одноразовый проект lab.sh. В Пеньке используем клиент установленного образа.
// Шлюз читает и отправляет события через штатный протокол и подмену VK этого проекта.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';

const peer = 2000000188;
const first = 'Встречаемся в девять.';
const corrected = 'Встречаемся в десять.';
const reconnect = 'Новое подключение беседы.';
const foreign = 880188;
const fixture = '/tmp/vk-fixture/';
const editLog = fixture + 'edits-188.jsonl';
const visible = fixture + 'visible-188';
const append = (file, row) => appendFileSync(file, JSON.stringify(row) + '\n');

// Нажатие и обычный вход приходят в одной странице. По доставке второго
// клиент точно знает, что первое событие уже обработано шлюзом.
export function install({ APIRequest, rows, answers, pages }) {
  const original = APIRequest.prototype.make;
  function page(cmid, click) {
    const message = {
      id: cmid,
      conversation_message_id: cmid,
      peer_id: peer,
      from_id: 73,
      text: 'Проверка ' + cmid,
      date: Math.floor(Date.now() / 1000),
      out: 0,
    };
    const updates = [];
    if (click) {
      const card = rows(answers).find((r) => r.peer_id === peer && r.keyboard);
      const button = JSON.parse(card.keyboard).buttons[0][0];
      updates.push({
        type: 'message_event',
        group_id: 42,
        object: {
          user_id: 73,
          peer_id: peer,
          conversation_message_id: card.conversation_message_id,
          event_id: 'stand-' + cmid,
          payload: JSON.parse(button.action.payload),
        },
      });
    }
    updates.push({
      type: 'message_new',
      group_id: 42,
      object: {
        message,
        client_info: { inline_keyboard: true, button_actions: ['callback'] },
      },
    });
    append(pages, updates);
  }
  APIRequest.prototype.make = async function () {
    const p = this.params;
    if (Number(p.peer_ids ?? p.peer_id) !== peer) return original.call(this);
    if (this.method === 'messages.edit') {
      // VK осуществил правку, но не вернул квитанцию. До перезапуска чтение
      // показывает прежнюю редакцию, поэтому объявлять успех ещё нельзя.
      append(editLog, { cmid: Number(p.cmid), text: p.message });
      page(12, true);
      throw Error('stand_188_receipt_lost');
    }
    if (this.method === 'messages.send') append(fixture + 'sends-188.jsonl', Number(p.random_id));
    const result = await original.call(this);
    if (this.method === 'messages.getConversationsById')
      result.response.items[0].chat_settings.pinned_messages_count = 0;
    if (this.method === 'messages.getByConversationMessageId' && existsSync(visible)) {
      for (const item of result.response.items) {
        for (const change of rows(editLog))
          if (change.cmid === item.conversation_message_id) item.text = change.text;
      }
    }
    if (this.method === 'messages.send' && p.message === first) page(11, false);
    if (this.method === 'messages.send' && p.message === reconnect) page(13, true);
    return result;
  };
}

async function evidence(mode) {
  assert.ok(existsSync(fixture + 'vk-provider.mjs'));
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(process.env.DATABASE_PATH, {
    fileMustExist: true,
    readonly: mode !== 'seed',
  });
  const answers = fixture + 'answers.jsonl';
  try {
    if (mode === 'seed') {
      // Намеренная коллизия: тот же VK-отправитель, чат, поколение, тип и текст.
      // Отличается только владелец квитанции. Настоящая личка не используется.
      const text = 'Сообщение другого помощника.';
      const hash = (value) => createHash('sha256').update(value).digest('hex');
      append(answers, {
        peer_id: peer,
        conversation_message_id: foreign,
        from_id: -42,
        text,
        out: 1,
      });
      db.prepare(
        `INSERT INTO gateway_actions
        (key,fingerprint,peer,generation,epoch,role,purpose,kind,revision,cmid,state,stamp,content,attachments)
        VALUES('foreign-188',?, ?,1,'','harness','reply','publish',1,?,'confirmed',?,?,?)`,
      ).run(hash(text), peer, foreign, Date.now(), hash(text), hash(''));
      return;
    }
    const revisions = db
      .prepare("SELECT target,state FROM gateway_actions WHERE peer=? AND kind='edit'")
      .all(peer);
    assert.equal(revisions.length, 1);
    const [edit] = revisions;
    const edits = readFileSync(editLog, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(edits, [{ cmid: edit.target, text: corrected }]);
    assert.equal(edit.state, mode === 'pending' ? 'pending' : 'confirmed');
    const sent = readFileSync(answers, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((r) => r.peer_id === peer && r.conversation_message_id !== foreign);
    assert.equal(sent.length, mode === 'pending' ? 2 : 3);
    const attempts = readFileSync(fixture + 'sends-188.jsonl', 'utf8')
      .trim()
      .split('\n')
      .map(Number);
    assert.deepEqual(
      attempts,
      sent.map((row) => Number(row.random_id)),
    );
    assert.equal(sent[0].conversation_message_id, edit.target);
    assert.equal(sent[0].text, first);
    assert.ok(sent[1].keyboard);
    if (mode === 'pending') console.log(edit.target);
    else assert.equal(sent[2].text, reconnect);
  } finally {
    db.close();
  }
}

async function client(mode, target) {
  const fromImage = (path) => import(new URL(path, import.meta.url).href);
  const { gatewayClient } = await fromImage('./dist/channels/vk/gateway-client.js');
  const { routedMessage } = await fromImage('./dist/channels/vk/gateway-protocol.js');
  const generation = mode === 'changed' ? 2 : 1;
  const scope = { chatId: 'vk:' + peer, generation };
  const bot = gatewayClient({
    socket: process.env.VK_GATEWAY_SOCKET,
    community: 42,
    owner: 73,
    snapshot: () => ({ ready: true, chats: [{ peer, generation, allowed: true }] }),
  });
  const choices = [],
    seen = [];
  bot.onAction(async (e) => {
    choices.push(e);
  });
  const stop = new AbortController();
  let online = false;
  const run = bot.transport.run(
    {
      async onGap() {
        online = false;
      },
      onResume() {
        online = true;
      },
      async onUpdates(batch) {
        for (const row of batch) seen.push(routedMessage(row)?.text);
        return true;
      },
    },
    stop.signal,
  );
  async function wait(check) {
    const end = Date.now() + 15000;
    while (!(await check())) {
      assert.ok(Date.now() < end, 'Не получено ожидаемое событие ' + mode);
      await pause(25);
    }
  }
  const act = (action) => bot.actions.perform(scope, action, () => true);
  const edit = { id: 'fix', kind: 'edit', purpose: 'reply', target, version: 1, text: corrected };
  try {
    await wait(() => online);
    assert.deepEqual([...bot.extensions(peer)].sort(), [
      'buttons',
      'edit',
      'map',
      'mixedAttachments',
      'pin',
      'reaction',
      'sticker',
    ]);
    assert.deepEqual(bot.extensions(73), []);
    assert.deepEqual(bot.actionCatalog(), {
      reactionChoices: [{ id: 2, label: 'Спасибо' }],
      stickerChoices: [{ id: 42, label: 'Да' }],
    });
    // Читаем статус разговора. Это же гарантирует, что шлюз принял снимок прав.
    const inspect = { kind: 'inspect', id: 'read', purpose: 'pin' };
    await wait(async () => (await act(inspect)).status === 'confirmed');
    if (mode === 'loss') {
      const original = await act({ id: 'reply', kind: 'publish', purpose: 'reply', text: first });
      assert.equal(original.status, 'confirmed');
      await wait(() => seen.includes('Проверка 11'));
      const card = await act({
        id: 'ask',
        kind: 'publish',
        purpose: 'card',
        target: '11',
        userId: 'vk:73',
        text: 'Придёте?',
        choice: { userId: 'vk:73', version: 1, labels: ['Да', 'Нет'] },
      });
      assert.equal(card.status, 'confirmed');
      assert.equal(
        (await act({ ...edit, id: 'foreign', target: String(foreign) })).status,
        'rejected',
      );
      assert.equal(
        (
          await act({
            id: 'not-listed',
            kind: 'sticker',
            purpose: 'reply',
            target: '11',
            sticker: 43,
          })
        ).status,
        'rejected',
      );
      const reaction = {
        id: 'unknown-reaction',
        kind: 'react',
        purpose: 'reply',
        target: '11',
        reaction: 3,
      };
      assert.equal((await act(reaction)).status, 'rejected');
      assert.equal((await act({ ...edit, target: original.messageId })).status, 'unknown');
      await wait(() => seen.includes('Проверка 12'));
      assert.deepEqual(
        choices.map((e) => [e.userId, e.index, e.generation]),
        [['vk:73', 1, 1]],
      );
    } else if (mode === 'recover') {
      const result = { status: 'confirmed', messageId: target, version: 2 };
      assert.deepEqual(await act({ ...edit, reconcileOnly: true }), result);
      assert.deepEqual(await act(edit), result);
      assert.equal((await act({ ...edit, id: 'rollback', text: first })).status, 'rejected');
    } else {
      assert.equal((await act({ ...edit, id: 'generation-2', version: 2 })).status, 'rejected');
      const marker = await act({ id: 'after', kind: 'publish', purpose: 'reply', text: reconnect });
      assert.equal(marker.status, 'confirmed');
      await wait(() => seen.includes('Проверка 13'));
      assert.equal(choices.length, 0);
    }
  } finally {
    stop.abort();
    await run;
  }
}

if (import.meta.main) {
  assert.match(process.env.STACK_INSTALLATION_ID, /^penek182-[a-z0-9]{8}$/u);
  const [, , mode, target] = process.argv;
  if (['loss', 'recover', 'changed'].includes(mode)) await client(mode, target);
  else if (['seed', 'pending', 'verified'].includes(mode)) await evidence(mode);
  else throw Error('Неизвестный режим проверки');
}
