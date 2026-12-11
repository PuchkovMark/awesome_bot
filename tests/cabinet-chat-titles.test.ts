import { expect, test, vi } from 'vitest';
import { cabinetOperations } from '../src/app/cabinet-bot';
import { readVkChatTitles } from '../src/channels/vk/chat-titles';
import type { VkApiCall } from '../src/channels/vk/api';
import { isVkGroupChatId } from '../src/channels/vk/normalize';
import { createAuthorizationService } from '../src/core/authorization/service';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { openStorage, scopeFor } from './helpers/connection-scope';

test('один запрос VK даёт название группы и имя собеседника только для выбранных диалогов', async () => {
  const request = vi.fn<VkApiCall>().mockResolvedValue({
    items: [
      { peer: { type: 'chat', id: 2000000001 }, chat_settings: { title: '  Кино\nи музыка ' } },
      { peer: { type: 'user', id: 42 } },
      { peer: { type: 'chat', id: 2000000002 }, chat_settings: { title: 'Другая группа' } },
      { peer: { type: 'user', id: 73 } },
    ],
    profiles: [
      { id: 42, first_name: 'Иван', last_name: 'Орлов' },
      { id: 73, first_name: 'Удалён', deactivated: 'deleted' },
      { id: 85, first_name: 'Участник группы' },
    ],
  });
  const ids = ['vk:2000000001', 'vk:42', 'vk:73', 'vk:85'] as const;
  const signal = new AbortController().signal;
  expect(await readVkChatTitles(request, ids, signal)).toEqual(
    new Map([
      ['vk:2000000001', 'Кино и музыка'],
      ['vk:42', 'Иван Орлов'],
    ]),
  );
  expect(request).toHaveBeenCalledExactlyOnceWith(
    'messages.getConversationsById',
    { peer_ids: '2000000001,42,73,85', extended: 1 },
    { signal: expect.any(AbortSignal) },
  );
});

test('обзор сохраняет доступные названия при сбое VK и отбрасывает ответ для сброшенного поколения', async () => {
  const storage = await openStorage(':memory:');
  try {
    const ownerId = 'vk:17';
    const scope = scopeFor(storage, 'vk:2000000001');
    const life = lifecycleBackend(storage);
    const authorization = await createAuthorizationService({
      store: storage.authorization,
      config: { ownerId, reasonMaxLength: 256, reasonRetentionDays: 30 },
    });
    await storage.chats.create(scope, {
      title: 'Сохранённое имя',
      enabled: true,
      responseMode: 'normal',
      createdAt: 0,
    });
    const chatTitles = vi.fn(async () => new Map([[scope.chatId, 'Имя из VK']]));
    const read = cabinetOperations({
      storage,
      authorization,
      ownerId,
      group: isVkGroupChatId,
      chatTitles,
    });
    expect(await read('vk:99', { operation: 'chats' })).toEqual({ ok: false, error: 'forbidden' });
    expect(chatTitles).not.toHaveBeenCalled();
    const list = () => read(ownerId, { operation: 'chats' });
    expect(await list()).toMatchObject({ value: { chats: [{ title: 'Имя из VK' }] } });
    chatTitles.mockRejectedValueOnce(new Error('VK недоступен'));
    expect(await list()).toMatchObject({ value: { chats: [{ title: 'Сохранённое имя' }] } });
    chatTitles.mockImplementationOnce(async () => {
      life.apply(life.begin(scope.chatId), { confidence: 'uncertain', bot: 'unknown' });
      life.ownerDecision(life.begin(scope.chatId), 'new');
      return new Map([[scope.chatId, 'Прежняя беседа']]);
    });
    const afterReset = await list();
    const current = life.current(scope.chatId);
    expect(current.generation).toBeGreaterThan(scope.generation);
    expect(afterReset).toMatchObject({
      value: { chats: [{ title: null, generation: current.generation }] },
    });
  } finally {
    await storage.close();
  }
});
