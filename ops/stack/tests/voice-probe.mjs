import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const load = (name) => import(pathToFileURL(join(process.cwd(), 'dist', name + '.js')).href);
const { openStorage } = await load('storage/index');
const { createLifecycleService } = await load('core/lifecycle/service');
const { speechDisclosure } = await load('core/chat-onboarding/introduction-text');
const { disclosureStore } = await load('storage/chat-disclosure-store');
const { recordingTranscripts } = await load('storage/recording-transcripts');
const { createTranscription } = await load('core/chat-queue/transcription');
const { createOpenAiSpeech } = await load('speech/openai');
const { routeMessage } = await load('core/message-router/routing');

const crashing = process.argv[2] === '--crash';
const root = crashing ? process.argv[3] : mkdtempSync(join(tmpdir(), 'voice-test-'));
const path = join(root, 'synthetic.sqlite');
let external = 0;
const blocked = () => {
  external++;
  throw new Error('Лишний внешний запрос');
};
globalThis.fetch = blocked;
assert.deepEqual(Object.keys(createOpenAiSpeech('test-key', { connect: blocked })), ['synthesize']);
if (!crashing) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--crash', root], {
    timeout: 15000,
    env: {},
    stdio: 'inherit',
  });
  assert.equal(child.signal, 'SIGKILL');
}
const storage = await openStorage(path);
const stop = new AbortController();
let running;
try {
  const chatId = 'vk:2000000041';
  const lifecycle = createLifecycleService({
    storage,
    ownerId: 'vk:73',
    source: {
      async observe() {
        return { bot: 'present', confidence: 'confirmed' };
      },
    },
  });
  const scope = (await lifecycle.verify(chatId)).scope;
  const notices = disclosureStore(storage);
  const settings = { responseMode: 'normal', enabled: true };
  if (crashing) {
    await storage.chats.create(scope, { ...settings, createdAt: 1 });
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
    const row = notices.ensure(scope, 'introduction', version);
    notices.finish(
      scope,
      notices.claim(scope, row.id, speechDisclosure, 1),
      'delivered',
      2,
      null,
      '1',
    );
  }
  const version = notices.gate(scope).version;
  assert.ok(version);
  const db = recordingTranscripts(storage);
  let downloads = 0,
    recognized = 0;
  const hold = Promise.withResolvers();
  const began = Promise.withResolvers();
  const worker = createTranscription({
    storage,
    signal: stop.signal,
    ready: () => true,
    scopes: () => [scope],
    hasSynthesis: true,
    port: {
      async inspect() {
        return { state: 'absent' };
      },
      async download() {
        downloads++;
        return { durationSeconds: 1, type: 'audio/ogg', bytes: Buffer.from('synthetic') };
      },
    },
    recognizer: {
      async transcribe() {
        if (crashing) {
          assert.equal(external, 0);
          process.kill(process.pid, 'SIGKILL');
        }
        if (++recognized === 1) return { kind: 'transcript', text: 'Пенёк, произнесённая команда' };
        began.resolve();
        await hold.promise;
        return { kind: 'failed' };
      },
    },
  });
  const decisions = [];
  function stage(id, ready) {
    const message = {
      chatId,
      userId: 'vk:41',
      messageId: String(id),
      role: 'user',
      senderBot: false,
      text: '',
      authorName: 'Тест',
      timestamp: Date.now(),
      attachmentCount: 1,
      isGroupChat: true,
    };
    const incoming = {
      ...message,
      kind: 'message',
      isAdmin: false,
      isBot: false,
      isMentioned: false,
      isReplyToBot: false,
      attachments: [
        {
          kind: 'audio_message',
          reference: '41:' + id,
          voiceTranscript: ready
            ? { state: 'ready', text: 'Пенёк, когда начнём?' }
            : { state: 'absent' },
        },
      ],
    };
    return worker.stage(
      scope,
      message,
      incoming,
      'normal',
      version,
      true,
      () => true,
      async (prepared) => {
        decisions.push([id, routeMessage({ message: prepared, settings }).kind]);
      },
    );
  }
  async function until(predicate) {
    for (let left = 200; left > 0; left--) {
      if (predicate()) return;
      await delay(10);
    }
    assert.fail('Стенд не дождался обработки');
  }
  if (crashing) stage(10);
  else assert.equal(db.pending(scope).length, 1);
  running = worker.run();
  if (crashing) await running;
  await until(() => !db.pending(scope).length);
  assert.deepEqual(decisions, []);
  const delayed = stage(11);
  await began.promise;
  stage(12, true);
  await until(() => decisions.length === 1);
  assert.deepEqual(decisions, [[12, 'ordinary']]);
  const text = {
    kind: 'message',
    chatId,
    userId: 'vk:41',
    messageId: '13',
    text: 'Обычный вопрос',
    isBot: false,
    isMentioned: true,
    isReplyToBot: false,
    isGroupChat: true,
    attachments: [],
  };
  assert.equal(routeMessage({ message: text, settings }).kind, 'ordinary');
  hold.resolve();
  await until(() => decisions.length === 2);
  assert.equal(db.get(scope, delayed.id)[0].state, 'failed');
  assert.deepEqual(decisions[1], [11, 'silence']);
  assert.equal(downloads, 2);
  assert.equal(external, 0);
  console.log(
    'Речь: восстановление после SIGKILL, задержка, текст VK и отказ проверены. Внешних вызовов 0.',
  );
} finally {
  stop.abort();
  await running;
  await storage.close();
  if (!crashing) rmSync(root, { recursive: true, force: true });
}
