import { expect, test, vi } from 'vitest';
import { createModelClient } from '../src/app/mastra/model';
import { openMastra } from '../src/app/mastra/runtime';
import { createLlmAdmission } from '../src/core/llm-admission';
import { createProfileUpdates } from '../src/core/profile-updates/service';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { rememberProfileUpdate } from '../src/storage/profile-update-intake';
import { personalDataStore } from '../src/storage/personal-data-store';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { completion, llmConfig } from './helpers/llm-http';

test.each([
  'обычный',
  'удаление',
  'правка',
  'отключение',
  'отказ от профиля',
  'правка после отправки',
])(
  'профиль через Mastra, проверка до передачи и применения — %s',
  async (mode) => {
    const storage = await openStorage(':memory:');
    const runtime = await openMastra();
    const scope = scopeFor(storage, 'vk:2000000043');
    const db = lifecycleBackend(storage).transaction(scope, (db) => db);
    const control = new AbortController();
    let task: Promise<void> | undefined;
    try {
      const at = Date.now() - 3700000;
      await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 1 });
      const row = await storage.messages.append(scope, {
        chatId: scope.chatId,
        userId: 'vk:41',
        isGroupChat: true,
        role: 'user',
        messageId: 'first',
        authorName: 'Ира',
        text: 'Я живу в Перми.',
        timestamp: at,
        senderBot: false,
      });
      lifecycleBackend(storage).transaction(scope, (db) =>
        rememberProfileUpdate(db, scope, row.id, at),
      );
      const edit = () =>
        db.prepare("UPDATE messages SET text='Я живу в Туле.' WHERE id=?").run(row.id);
      const fetch = vi.fn(async () => {
        if (mode === 'правка после отправки') edit();
        return Response.json({
          ...completion(
            JSON.stringify([{ ref: 'm1', author: 'u1', field: 'city', value: 'Перми' }]),
          ),
          usage: { prompt_tokens: 25, completion_tokens: 6 },
        });
      });
      const stats = vi.fn();
      const worker = createProfileUpdates({
        storage,
        signal: control.signal,
        client: createModelClient(runtime, llmConfig, 'profile', { window: 32768, fetch }),
        scope: () => scope,
        group: () => true,
        sessionId: () => 'profile-test',
        llmAdmission: createLlmAdmission(),
        modelContextTokens: 32768,
        maxOutputTokens: 1024,
        logger: {
          event: (e) => {
            if (e.event === 'profile_update_stats') {
              stats(e.outcome);
              control.abort();
            }
          },
          componentError: vi.fn(),
          debugError: vi.fn(),
          debugText: vi.fn(),
        },
      });
      task = worker.run();
      expect(db.prepare('SELECT attempt_key FROM profile_update_runs').pluck().get()).toBeTruthy();
      expect(fetch).not.toHaveBeenCalled();
      if (mode === 'удаление') db.prepare('DELETE FROM messages WHERE id=?').run(row.id);
      if (mode === 'правка') edit();
      if (mode === 'отключение')
        db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(scope.chatId);
      if (mode === 'отказ от профиля')
        personalDataStore(storage).disable(scope, 'vk:41', Date.now());
      await task;
      const sent = mode === 'обычный' || mode === 'правка после отправки';
      expect(fetch).toHaveBeenCalledTimes(Number(sent));
      expect(stats).toHaveBeenCalledWith(mode === 'обычный' ? 'processed' : 'discarded');
      expect(db.prepare('SELECT input_tokens FROM token_budget_attempts').pluck().all()).toEqual(
        sent ? [25] : [],
      );
      expect(db.prepare('SELECT value FROM profile_facts').pluck().all()).toEqual(
        mode === 'обычный' ? ['Перми'] : [],
      );
      if (mode.startsWith('правка'))
        expect(db.prepare('SELECT message_id FROM profile_update_waiting').pluck().all()).toEqual([
          row.id,
        ]);
    } finally {
      control.abort();
      await task;
      await runtime.shutdown();
      await storage.close();
    }
  },
  30000,
);
