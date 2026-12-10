// Файл заменяет dist/app/cli.js только в изолированном контейнере проверки.
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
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
let sent;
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
  if (method === 'messages.send' && Number(args.peer_ids) === 73) {
    sent = {
      peer_id: 73,
      from_id: -314,
      conversation_message_id: 117,
      text: args.message,
      date: Math.floor(Date.now() / 1000),
    };
    return [{ peer_id: 73, conversation_message_id: 117, message_id: 117 }];
  }
  if (method === 'messages.getByConversationMessageId')
    return { items: sent && Number(args.peer_id) === 73 ? [sent] : [] };
  if (method === 'users.get') return [{ id: 73, first_name: 'Тест' }];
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
    listener.onReady();
    listener.onResume?.('previous_position');
    await stopped;
  },
};
const result = await runApplication(config, createLogger({ level: 'silent' }), stop.signal, {
  vk: { api, transport },
  client: {
    async complete() {
      throw Error('Служебные чтения не вызывают модель беседы');
    },
  },
  bindService: bindProcessService,
  onboardingIntervalMs: 100,
});
if (process.connected) process.disconnect();
if (result) throw Error('Остановка тестового бота: ' + result);
