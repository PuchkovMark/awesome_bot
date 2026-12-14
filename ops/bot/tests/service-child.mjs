// Файл заменяет dist/app/cli.js только в изолированном контейнере проверки.
import { once } from 'node:events';
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { loadApplicationConfig } from '../config/application.js';
import { createVkApi } from '../channels/vk/api.js';
import { createLogger } from '../logger/index.js';
import { lifecycleBackend } from '../storage/lifecycle-store.js';
import { openStorage } from '../storage/index.js';
import { disclosureStore } from '../storage/chat-disclosure-store.js';
import { initializePrompt, resolveApplicationChat } from './setup.js';
import { runApplication } from './service.js';
import { bindProcessService } from './bot-service.js';

const database = process.env.DATABASE_PATH;
if (!database?.endsWith('/isolated.sqlite'))
  throw Error('Требуется изолированная тестовая SQLite.');
const { config } = loadApplicationConfig({
  readFile: () => '',
  env: {
    DATABASE_PATH: database,
    DOCUMENT_WORKSPACE_DIR: process.env.DOCUMENT_WORKSPACE_DIR,
    VK_TOKEN: 'synthetic',
    VK_GROUP_ID: '314',
    BOT_OWNER_ID: 'vk:73',
    OPENCODE_API_KEY: 'synthetic',
    LLM_SESSION_SECRET: 'synthetic-session',
    MODEL_CONTEXT_TOKENS: '16000',
    MESSAGE_RETENTION_DAYS: '30',
    LLM_MODEL: 'synthetic',
  },
});
const stop = new globalThis.AbortController();
await writeFile('/tmp/isolated-receiver.pid', String(process.pid));
process.once('SIGTERM', () => stop.abort());
process.once('disconnect', () => stop.abort());
await writeFile('/tmp/service-prompt', 'Тестовый собеседник.');
if (await initializePrompt(config, '/tmp/service-prompt'))
  throw Error('Тестовый промпт недоступен.');
const peer = 2000000004;
const storage = await openStorage(database);
const known =
  lifecycleBackend(storage).ownerConnections('vk', (id) => id === 'vk:' + peer, '', 1).length > 0;
try {
  const store = disclosureStore(storage);
  if (!store.latest())
    store.register(
      {
        provider: 'OpenCode Go',
        dataPolicy: 'test',
        storagePolicy: 'isolated',
        detailsText: 'Тестовая группа',
        detailsUrl: 'https://example.test/data',
        ownerContact: 'Тест',
        change: 'material',
      },
      Date.now(),
    );
} finally {
  await storage.close();
}
const probe = process.env.ISOLATION_PROBE === '1';
const records = new Map();
const remember = (message) =>
  records.set(message.peer_id + '/' + message.conversation_message_id, message);
const activeChat = 2000000005;
const privatePeer = 88;
let serial = Math.floor(Date.now() / 1000);
let probeId = 0;

const api = createVkApi(314, async (method, args) => {
  if (method === 'messages.getConversationsById')
    return {
      items: [
        {
          peer: { id: Number(args.peer_ids) },
          can_write: { allowed: Number(args.peer_ids) !== peer },
          chat_settings: { state: 'in' },
        },
      ],
    };
  if (method === 'messages.isMessagesFromGroupAllowed') return { is_allowed: 1 };
  if (method === 'messages.getConversationMembers')
    return { items: [{ member_id: -314, is_admin: true }] };
  if (method === 'messages.send') {
    const destination = Number(args.peer_ids);
    if (destination !== 73 && (!probe || ![privatePeer, activeChat].includes(destination)))
      throw Error('non_fixture_destination');
    const sent = {
      peer_id: destination,
      from_id: -314,
      conversation_message_id: ++serial,
      text: String(args.message),
      date: Math.floor(Date.now() / 1000),
    };
    remember(sent);
    if (sent.text.includes('Ответ стенда'))
      await appendFile('/tmp/isolated-delivery-' + probeId, destination + '\n');
    return [{ ...sent, message_id: serial }];
  }
  if (method === 'messages.getByConversationMessageId')
    return {
      items: String(args.conversation_message_ids)
        .split(',')
        .map((id) => records.get(args.peer_id + '/' + id))
        .filter(Boolean),
    };
  if (method === 'users.get')
    return String(args.user_ids)
      .split(',')
      .map((id) => ({ id: Number(id), first_name: 'Тест' }));
  if (method === 'messages.setActivity') return 1;
  throw Error('Метод синтетического VK недоступен');
});
const transport = {
  async run(listener, signal) {
    const stopped = once(signal, 'abort');
    await listener.onGap('startup');
    await resolveApplicationChat(
      { databasePath: database, ownerId: 'vk:73' },
      'vk:' + peer,
      known ? 'continue' : 'new',
    );
    if (probe) {
      for (const target of [activeChat, privatePeer])
        await resolveApplicationChat(
          { databasePath: database, ownerId: 'vk:73' },
          'vk:' + target,
          known ? 'continue' : 'new',
        );
    }
    listener.onReady();
    listener.onResume?.('previous_position');
    while (probe && !signal.aborted) {
      await once(process, 'SIGUSR2', { signal }).catch(() => {});
      if (signal.aborted) break;
      const id = Number(await readFile('/tmp/isolated-probe', 'utf8'));
      if (![1781, 1782, 1783].includes(id)) throw Error('invalid_fixture');
      probeId = id;
      for (const target of [activeChat, privatePeer]) {
        const message = {
          peer_id: target,
          from_id: target === privatePeer ? privatePeer : 41,
          conversation_message_id: id,
          text: '[club314|Пенёк] Вопрос ' + id,
          date: Math.floor(Date.now() / 1000),
          out: 0,
        };
        remember(message);
        const events = [{ type: 'message_new', group_id: 314, object: { message } }];
        await listener.onUpdates(events);
        if (id === 1782) await listener.onUpdates(events);
      }
    }
    await stopped;
  },
};
const result = await runApplication(config, createLogger({ level: 'info' }), stop.signal, {
  vk: { api, transport },
  client: {
    async complete(request) {
      if (probe) {
        if (/openclaw-file-178|openclaw-private/u.test(JSON.stringify(request)))
          throw Error('private_document_disclosed');
        return { kind: 'complete', text: 'Ответ стенда', usage: { input: 1, output: 1 } };
      }
      throw Error('Служебные чтения не вызывают модель беседы');
    },
  },
  bindService: bindProcessService,
  onboardingIntervalMs: 100,
});
if (process.connected) process.disconnect();
if (result) throw Error('Остановка тестового бота: ' + result);
