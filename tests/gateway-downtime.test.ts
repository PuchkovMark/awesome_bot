import { test, expect } from 'vitest';
import Database from 'better-sqlite3';
import { pollMessage } from './helpers/vk-poll-pages';
import { gatewayStand, wait } from './helpers/gateway-stand';

test('отказ и возврат Пенька, смешанная страница, потеря квитанции страницы и рестарт шлюза', async () => {
  const s = await gatewayStand();
  try {
    await s.startBot();
    s.feed.add(pollMessage(s.group, 1, 'До остановки'));
    await wait(() => s.seen.length === 1);
    await s.stopBot();
    const reply = pollMessage(s.group, 4, 'А ещё?');
    Object.assign(reply.object.message, {
      reply_message: { from_id: -314, peer_id: s.group, conversation_message_id: 1, text: 'Ответ' },
    });
    const page = [
      pollMessage(s.group, 2, 'Обсуждение в группе'),
      pollMessage(s.group, 3, '[club314|Пенёк] Вопрос', s.group + 1),
      reply,
      pollMessage(s.group, 5, 'Пенёк, ответь', 10_000_000_042),
      pollMessage(41, 6, '/помощь'),
      pollMessage(s.group, 7, 'Кодекс, вопрос', 73),
      pollMessage(s.group + 1, 8, '[club314|Пенёк] Вопрос'),
      pollMessage(74, 9, 'OpenClaw, помоги', 74),
    ];
    const before = s.feed.stopBeforeAcknowledgement();
    s.feed.add(...page);
    await before;
    expect(s.sent.map((x) => x.params.message)).toEqual(Array(5).fill('Пенёк недоступен'));
    expect(s.sent.map((x) => x.params.peer_ids)).toEqual([
      String(s.group),
      String(s.group),
      String(s.group),
      '41',
      '74',
    ]);
    await s.stopGateway();
    await s.start();
    await s.startBot();
    s.feed.add(...page);
    s.feed.add(pollMessage(41, 10, 'После возврата'));
    await wait(() => s.seen.length === 2);
    expect(s.seen).toEqual(['До остановки', 'После возврата']);
    expect(s.sent).toHaveLength(5);
  } finally {
    await s.close();
  }
});
test('обрыв после выдачи не порождает вторую команду', async () => {
  const s = await gatewayStand();
  try {
    await s.startBot(() => false);
    const command = pollMessage(41, 23, '/помощь');
    s.feed.add(command);
    await wait(() => s.feed.requests.includes('1'));
    s.feed.add(command);
    await wait(() => s.feed.requests.includes('2'));
    expect(s.seen).toEqual(['/помощь']);
    const db = new Database(s.files.path, { readonly: true });
    try {
      expect(db.prepare('SELECT state FROM gateway_receipts').pluck().get()).toBe('uncertain');
    } finally {
      db.close();
    }
  } finally {
    await s.close();
  }
});
test('доступ проверяется повторно после выключения, при сбое уведомления сохраняется random_id', async () => {
  let attempts = 0;
  const s = await gatewayStand({
    async request(_method, args) {
      if (!attempts++) throw Error('lost');
      return [{ peer_id: Number(args.peer_ids), conversation_message_id: 12 }];
    },
  });
  try {
    await s.startBot();
    s.change({ ready: true, chats: [{ peer: s.group, generation: 1, allowed: false }] });
    s.feed.add(pollMessage(s.group, 2, 'включена пауза'));
    await wait(() => s.feed.requests.includes('1'));
    await s.stopBot();
    s.feed.add(pollMessage(s.group, 3, 'Пенёк, привет'), pollMessage(41, 8, '/помощь'));
    await wait(() => s.feed.requests.includes('2'));
    expect(s.sent).toHaveLength(2);
    expect(s.sent[0]?.params).toEqual(s.sent[1]?.params);
    expect(s.sent[0]?.params.peer_ids).toBe('41');
  } finally {
    await s.close();
  }
});
test('постоянный отказ от первой лички не прерывает получение новых страниц', async () => {
  const s = await gatewayStand({
    async request(_method, args) {
      const peer_id = Number(args.peer_ids);
      return [
        peer_id === 41
          ? { peer_id, error: { error_code: 901 } }
          : { peer_id, conversation_message_id: 7 },
      ];
    },
  });
  try {
    s.feed.add(pollMessage(41, 4, '/помощь'));
    s.feed.add(pollMessage(41, 4, '/помощь'), pollMessage(43, 5, 'Вопрос', 43));
    await wait(() => s.feed.requests.includes('2'));
    expect(s.sent.map((x) => x.params.peer_ids)).toEqual(['41', '43']);
  } finally {
    await s.close();
  }
});
