// Временный каталог содержит только подготовленные benchmark.sh файлы.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
// Замер выполняется после сборки из каталога с записями. При первом lint каталога dist ещё нет.
const built = (name) => import(new URL('../../../dist/' + name + '.js', import.meta.url).href);
const { openStorage } = await built('storage/index');
const { createLifecycleService, createChatQueue } = await built('core/index');
const { createTranscription } = await built('core/chat-queue/transcription');
const { disclosureStore } = await built('storage/chat-disclosure-store');
const { speechDisclosure } = await built('core/chat-onboarding/introduction-text');

const storage = await openStorage(':memory:');
const lifecycle = createLifecycleService({
  storage,
  ownerId: 'vk:73',
  source: {
    async observe() {
      return { bot: 'present', confidence: 'confirmed' };
    },
  },
});
const source = (await lifecycle.verify('vk:2000000041')).scope;
const other = (await lifecycle.verify('vk:2000000042')).scope;
for (const scope of [source, other])
  await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 1 });
const notices = disclosureStore(storage);
const version = notices.register(
  {
    provider: 'OpenCode Go',
    dataPolicy: 'history',
    storagePolicy: 'chat',
    detailsText: speechDisclosure,
    detailsUrl: 'https://example.test/details',
    ownerContact: 'Тест',
    change: 'material',
  },
  1,
);
const intro = notices.ensure(source, 'introduction', version);
notices.finish(
  source,
  notices.claim(source, intro.id, speechDisclosure, 1),
  'delivered',
  2,
  null,
  '1',
);
let response;
const queue = createChatQueue({
  storage,
  tracing: { messageRetentionDays: 30 },
  handler: async (work) => {
    assert.equal(work.scope.chatId, other.chatId);
    response.resolve(performance.now());
    return 'completed';
  },
});
let id = 0;
const message = (scope, text) => ({
  chatId: scope.chatId,
  userId: 'vk:41',
  messageId: String(++id),
  role: 'user',
  senderBot: false,
  text,
  authorName: 'Тест',
  timestamp: Date.now(),
  isGroupChat: true,
});
async function sample() {
  const delays = [];
  for (let index = 0; index < 20; index++) {
    await delay(40);
    const start = performance.now();
    response = Promise.withResolvers();
    const task = await queue.admit(other, message(other, 'Обычный вопрос'), () => true);
    assert.equal(task.status, 'queued');
    delays.push((await response.promise) - start);
  }
  delays.sort((a, b) => a - b);
  return { median: +((delays[9] + delays[10]) / 2).toFixed(2), p95: +delays[18].toFixed(2) };
}
const stop = new AbortController();
const began = Promise.withResolvers();
const done = Promise.withResolvers();
let worker;
try {
  await queue.start();
  const pcm = readFileSync('inbox/5-0.wav');
  const bytes = pcm.subarray(pcm.indexOf('data') + 8);
  assert.equal(bytes.length, 160000);
  const port = {
    async inspect() {
      return { state: 'absent' };
    },
    async download() {
      return { bytes };
    },
  };
  let active = 0;
  const recognizer = {
    async transcribe() {
      assert.equal(++active, 1);
      const child = spawn('./recognize', ['base'], {
        env: { LD_LIBRARY_PATH: process.cwd() + '/runtimes/linux-x64', OMP_NUM_THREADS: '1' },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const result = Promise.withResolvers();
      child.once('close', (code) => result.resolve(code));
      child.stdout.resume();
      child.stdin.end(bytes);
      began.resolve();
      assert.equal(await result.promise, 0);
      active--;
      return { kind: 'transcript', text: 'Проверка задержки' };
    },
  };
  const transcription = createTranscription({
    storage,
    port,
    recognizer,
    hasSynthesis: false,
    signal: stop.signal,
    scopes: () => [source],
    ready: () => true,
  });
  worker = transcription.run();
  const idle = await sample();
  let completed = 0;
  for (let i = 0; i < 2; i++) {
    const item = { ...message(source, ''), attachmentCount: 1 };
    transcription.stage(
      source,
      item,
      { ...item, attachments: [{ reference: '41:' + id, voiceTranscript: { state: 'absent' } }] },
      'normal',
      version,
      true,
      () => true,
      async () => {
        if (++completed === 2) done.resolve();
      },
    );
  }
  await began.promise;
  const concurrent = await sample();
  assert.equal(active, 1);
  await done.promise;
  console.log(JSON.stringify({ queueToHandlerMs: { idle, concurrent }, n: 20 }));
} finally {
  stop.abort();
  await worker;
  await queue.stop();
  await storage.close();
}
