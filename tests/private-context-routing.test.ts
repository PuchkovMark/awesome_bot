import { expect, test } from 'vitest';
import { privateBridgeStore } from '../src/storage/vk-private-bridge';
import { commandHelp } from '../src/app/command-help';
import {
  conversationCommand,
  directReference,
  selectedReference,
} from '../src/core/context/private-conversation';
import { fixture, peer, until } from './helpers/application-response-fixture';
import { vkPollPages, pollMessage } from './helpers/vk-poll-pages';
import { directRoute } from './helpers/owner-vk-fixture';
import { recording, mockVoice } from './helpers/recorded-voice';
import { privateFixture } from './helpers/private-contexts';
import { conversationText } from '../src/app/private-context-commands';

test('только собственная прямая команда без пересылки, голосовой расшифровки, файла и подмены адресата', async () => {
  const message = {
    kind: 'message',
    chatId: 'vk:41',
    userId: 'vk:41',
    text: '/новый-контекст [id1|Ира] @club1',
    messageId: '1',
    authorName: 'Ира',
    isGroupChat: false,
    isAdmin: false,
    isBot: false,
    isReplyToBot: false,
    isMentioned: false,
    timestamp: 1,
    attachments: [],
  } as const;
  expect(conversationCommand(message)).toEqual({ kind: 'new', title: '［id1｜Ира］ ＠club1' });
  for (const input of [
    { ...message, userId: 'vk:42' as const },
    { ...message, isGroupChat: true },
    { ...message, isBot: true },
    { ...message, hasOtherAddress: true },
    { ...message, hasForwarded: true },
    { ...message, replyAddress: 'unknown' as const },
    { ...message, attachments: [{ kind: 'doc' as const }] },
    { ...message, literalText: 'Пересланная строка' },
  ])
    expect(conversationCommand(input)).toBeUndefined();
  expect(
    conversationCommand({ ...message, text: '/новый-контекст ' + 'я'.repeat(49) }),
  ).toMatchObject({ kind: 'invalid' });
  expect(conversationCommand({ ...message, text: '/контексты 0' })).toMatchObject({
    kind: 'invalid',
  });
  const explicit = { ...message, text: 'Сверимся с №4 по поездке?' };
  expect(directReference(explicit)).toBe(true);
  expect(selectedReference(explicit.text, '№4', 'поездке')).toMatchObject({ number: 4 });
  expect(selectedReference(explicit.text, '№4', 'поездка')).toBeUndefined();
  expect(selectedReference(explicit.text, '№5', 'поездке')).toBeUndefined();
  expect(selectedReference('Папка «Работа»', '«Работа»', 'Работа')).toBeUndefined();
  for (const input of [
    { ...explicit, userId: 'vk:42' as const },
    { ...explicit, isGroupChat: true },
    { ...explicit, isBot: true },
    { ...explicit, hasOtherAddress: true },
    { ...explicit, hasForwarded: true },
    { ...explicit, replyToMessageId: '2' },
    { ...explicit, replyAddress: 'unknown' as const },
    { ...explicit, attachments: [{ kind: 'doc' as const }] },
    { ...explicit, literalText: 'Пересланная строка' },
    { ...explicit, text: 'Напомни мне в 2030 проверить список' },
  ])
    expect(directReference(input)).toBe(false);
  const f = await privateFixture();
  try {
    expect(
      commandHelp('owner', f.scope, true, 'normal', 'vk:41', '/помощь контексты'),
    ).not.toContain('/новый-контекст');
    expect(commandHelp('owner', undefined, false, 'normal', 'vk:41', '/помощь')).not.toContain(
      'контекст',
    );
    expect(
      commandHelp('member', undefined, true, 'normal', 'vk:41', '/помощь контексты'),
    ).toContain('/сжать');
  } finally {
    await f.storage.close();
  }
});

test('одна страница без переписки, с одинаковыми именами, датами в UTC и подсказкой адресата', async () => {
  const f = await privateFixture();
  try {
    await f.append('Закрытая переписка');
    for (let n = 2; n <= 10; n++)
      await f.command({ kind: 'new', title: 'Работа' }, Date.UTC(2028, 11, n));
    const first = await f.command({ kind: 'list', page: 1 });
    const second = await f.command({ kind: 'list', page: 2 });
    if (first.kind !== 'list' || second.kind !== 'list') throw Error('Ожидаются страницы');
    expect(first.items).toHaveLength(8);
    expect(first.items.map((r) => r.number)).toEqual([10, 9, 8, 7, 6, 5, 4, 3]);
    expect(second.items.map((r) => r.number)).toEqual([2, 1]);
    const text = conversationText(first, true);
    expect(text).toContain('Пенёк, /контексты 2');
    expect(text).toMatch(/10 · Работа · 10 декабря 2028.*открыт/);
    expect(conversationText(second, false)).not.toMatch(/Закрытая|Следующая|Пенёк,/);
  } finally {
    await f.storage.close();
  }
});

test('привязанный владелец получает копируемые команды с обращением. Сообщения другому адресату не меняют разговор', async () => {
  const feed = vkPollPages();
  const app = await fixture({ transport: feed.transport });
  try {
    const store = privateBridgeStore(app.storage, 314, 73);
    directRoute(store, true, {
      peerId: 73,
      authorId: 73,
      cmid: 1,
      timestamp: 1000,
      text: store.issue().code,
      reply: undefined,
      attachments: [],
      isMentioned: false,
    });
    store.finish(1, store.link()!.epoch!);
    const sent = () => app.sends.filter((row) => row.peer_id === 73);
    let n = 410;
    const ask = async (text: string, reply?: unknown) => {
      const before = sent().length;
      const message = pollMessage(73, ++n, text, 73);
      if (reply) Object.assign(message.object.message, { reply_message: reply });
      feed.add(message);
      await until(() => expect(sent().length, text).toBe(before + 1));
      return sent().at(-1)!;
    };
    const created = await ask('Пенёк, /новый-контекст Работа');
    expect(created.text).toContain('Открыт разговор №2');
    await until(() =>
      expect(app.introductions.filter((row) => row.peer_id === 73)).toHaveLength(1),
    );
    n = created.conversation_message_id + 1;
    const list = await ask('/контексты', created);
    expect(list.text).toContain('Пенёк, /контекст 2');
    const help = await ask('Пенёк, /помощь контексты');
    expect(help.text).toContain('Пенёк, /удалить-контекст 2');
    const warning = await ask('Пенёк, /удалить-контекст 2');
    const command = warning.text.split('\n').at(-1)!;
    expect(command).toMatch(/^Пенёк, \/подтвердить-удаление-контекста [0-9a-f]{12}$/);
    const conflict = pollMessage(73, ++n, 'Кодекс, /новый-контекст Чужой', 73);
    Object.assign(conflict.object.message, { reply_message: created });
    feed.add(conflict);
    await until(() => expect(store.owner.get(n)).toBeDefined());
    expect(
      app.db
        .prepare("SELECT highest FROM private_context_heads WHERE chat_id='vk:73'")
        .pluck()
        .get(),
    ).toBe(2);
    expect((await ask(command)).text).toContain('Разговор №2 удалён');
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 20000);

test('команда в группе, пересылке и голосовом сообщении не открывает новый разговор. Ответ на проверенный файл открывает его разговор', async () => {
  const voice = mockVoice();
  const app = await fixture({ voice, documentFetch: async () => new Response('Текст файла') });
  try {
    const group = app.submit('/новый-контекст Не открывать', 73, undefined, peer);
    await app.journaled(group);
    expect(app.db.prepare('SELECT count(*) FROM private_context_heads').pluck().get()).toBe(0);
    const number = (id: number) =>
      app.db
        .prepare(
          'SELECT p.number FROM messages m JOIN private_context_messages p ON p.message_id=m.id WHERE m.chat_id=? AND m.platform_message_id=?',
        )
        .pluck()
        .get('vk:41', String(id));
    const active = () =>
      app.db
        .prepare("SELECT active FROM private_context_heads WHERE chat_id='vk:41'")
        .pluck()
        .get();
    const file = app.submit('Документ в первом разговоре', 41, undefined, 41, false, undefined, [
      {
        type: 'doc',
        doc: {
          id: 52,
          owner_id: 41,
          ext: 'txt',
          title: 'Запись.txt',
          url: 'https://docs.vk.ru/52',
        },
      },
    ]);
    await until(() => expect(number(file)).toBe(1));
    app.submit('/новый-контекст Следующий', 41, undefined, 41);
    await until(() => expect(active()).toBe(2));
    const fileReply = app.submit('А что в этом документе?', 41, app.message(file, 41), 41);
    await until(() => expect(active()).toBe(1));
    const fwd = app.submit('/новый-контекст Из пересылки', 41, undefined, 41, true);
    const voiceRequest = app.submit('', 41, undefined, 41, false, undefined, [
      recording('/новый-контекст Голос'),
    ]);
    await until(() => expect(number(voiceRequest)).toBe(1));
    expect(number(fwd)).toBe(1);
    expect(number(fileReply)).toBe(1);
    expect(active()).toBe(1);
    expect(
      app.db
        .prepare("SELECT highest FROM private_context_heads WHERE chat_id='vk:41'")
        .pluck()
        .get(),
    ).toBe(2);
  } finally {
    await app.close();
  }
}, 20000);

test('распознавание завершается после следующей команды и не переносит ответ в новое место', async () => {
  const voice = mockVoice();
  const waiting = Promise.withResolvers<Awaited<ReturnType<typeof voice.transcribe>>>();
  voice.transcribe.mockImplementationOnce(() => waiting.promise);
  const app = await fixture({ voice });
  try {
    const active = () =>
      app.db
        .prepare("SELECT active FROM private_context_heads WHERE chat_id='vk:41'")
        .pluck()
        .get();
    const first = app.submit('Планы из первого разговора', 41, undefined, 41);
    await until(() => expect(app.complete).toHaveBeenCalledOnce());
    app.submit('/новый-контекст Вторая тема', 41, undefined, 41);
    await until(() => expect(active()).toBe(2));
    const id = app.submit('', 41, app.message(first, 41), 41, false, undefined, [recording()]);
    await until(() => expect(voice.transcribe).toHaveBeenCalledOnce());
    expect(active()).toBe(1);
    app.submit('/контекст 2', 41, undefined, 41);
    await until(() => expect(active()).toBe(2));
    waiting.resolve({ kind: 'transcript', text: 'Расскажи про те же планы', cpuMs: 12 });
    await until(() => expect(app.complete.mock.calls.length).toBeGreaterThan(1));
    expect(JSON.stringify(app.complete.mock.calls.at(-1)![0].messages)).toContain(
      'Планы из первого разговора',
    );
    expect(
      app.db
        .prepare(
          'SELECT p.number FROM messages m JOIN private_context_messages p ON p.message_id=m.id WHERE m.chat_id=? AND m.platform_message_id=?',
        )
        .pluck()
        .get('vk:41', String(id)),
    ).toBe(1);
    expect(active()).toBe(2);
  } finally {
    waiting.resolve({ kind: 'failed', cpuMs: 0 });
    await app.close();
  }
}, 20000);
