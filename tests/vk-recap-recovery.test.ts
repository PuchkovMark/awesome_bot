import { expect, test, vi } from 'vitest';
import { vkRecapVerifier, vkRecapChange } from '../src/channels/vk/recap-recovery';
import type { RecapCandidate } from '../src/contracts/recap-recovery';
const chat = 'vk:2000000005';
const peer = 2000000005;
const source = (id: number): RecapCandidate => ({
  id,
  platformId: String(id),
  authorId: 'vk:12',
  role: 'user',
  timestamp: 1000,
  text: 'Было',
});
const row = (id: number) => ({
  peer_id: peer,
  conversation_message_id: id,
  from_id: 12,
  date: 1,
  text: 'Было',
});
test('проверка личного мема видит только свой диалог и учитывает обращение владельца к Пеньку', async () => {
  const request = vi.fn(async () => ({
    items: [{ ...row(1), peer_id: 12, text: 'Пенёк, Было' }],
  }));
  const signal = new AbortController().signal;
  const allow = async () => true;
  const verify = vkRecapVerifier({ request }, 5, signal, allow, { owner: 12 });
  await expect(
    vkRecapVerifier({ request }, 5, signal, allow)('vk:12', [source(1)], () => true),
  ).rejects.toThrow('recap_access_unavailable');
  await expect(verify('vk:13', [source(1)], () => true)).rejects.toThrow(
    'recap_access_unavailable',
  );
  expect(request).not.toHaveBeenCalled();
  expect(await verify('vk:12', [source(1)], () => true)).toEqual([
    { id: 1, outcome: 'confirmed', editedText: null },
  ]);
  const other = vkRecapVerifier({ request }, 5, signal, allow, { owner: 13 });
  expect(await other('vk:12', [source(1)], () => true)).toEqual([{ id: 1, outcome: 'mismatch' }]);
});

test('сверка возвращает результат для каждого запрошенного номера только в нужной беседе', async () => {
  const request = vi.fn(async () => ({
    items: [
      { ...row(2), text: 'Стало', update_time: 5 },
      { ...row(3), peer_id: peer + 1 },
      row(5),
      row(5),
      { ...row(4), deleted: 1 },
      row(1),
      row(20),
    ],
  }));
  const read = vkRecapVerifier({ request }, 5, new AbortController().signal, async () => true);
  expect(await read(chat, [1, 2, 3, 4, 5].map(source), () => true)).toEqual([
    { id: 1, outcome: 'confirmed', editedText: null },
    { id: 2, outcome: 'confirmed', editedText: 'Стало' },
    { id: 3, outcome: 'missing' },
    { id: 4, outcome: 'deleted' },
    { id: 5, outcome: 'mismatch' },
  ]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(vkRecapChange({ group_id: 6, type: 'message_edit', object: row(1) }, 5)).toBeUndefined();
  expect(vkRecapChange({ group_id: 5, type: 'message_edit', object: row(1) }, 5)).toEqual({
    chat,
    platformId: '1',
    deleted: false,
  });
});
test('потеря допуска не подтверждает записи', async () => {
  let current = true;
  const request = vi.fn(async () => {
    current = false;
    return { items: [row(1)] };
  });
  const read = vkRecapVerifier({ request }, 5, new AbortController().signal, async () => true);
  await expect(read(chat, [source(1)], () => current)).rejects.toThrow();
  const denied = vkRecapVerifier({ request }, 5, new AbortController().signal, async () => false);
  await expect(denied(chat, [source(1)], () => true)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

test('сверка голосового сопоставляет подпись с каждой исходной записью без чтения звука', async () => {
  const ready = {
    ...source(1),
    recordings: [
      { position: 0, reference: '12:6' },
      { position: 2, reference: '12:7' },
    ],
  };
  const recording = (id: number) => ({
    type: 'audio_message',
    audio_message: { owner_id: 12, id },
  });
  const request = vi.fn(async () => ({
    items: [{ ...row(1), attachments: [recording(6), { type: 'photo' }, recording(7)] }],
  }));
  const read = vkRecapVerifier({ request }, 5, new AbortController().signal, async () => true);
  expect(await read(chat, [ready], () => true)).toEqual([
    { id: 1, outcome: 'confirmed', editedText: null },
  ]);
  const replaced = {
    ...ready,
    recordings: [
      { position: 0, reference: '12:6' },
      { position: 2, reference: '12:9' },
    ],
  };
  expect(await read(chat, [replaced], () => true)).toEqual([{ id: 1, outcome: 'mismatch' }]);
});

test('местная подпись мема заменяет пустую подпись VK только у подтверждённого фото', async () => {
  const original = { type: 'photo', photo: { id: 18, owner_id: -5 } };
  const request = vi.fn(async () => ({
    items: [
      { attachments: [original] },
      { attachments: [{ type: 'photo', photo: { id: 19, owner_id: -5 } }] },
      { attachments: [original], update_time: 2 },
      { attachments: [] },
      { attachments: [original, original] },
      { attachments: [original], text: 'Мем «а / б»' },
    ].map((item, i) => ({ ...row(i + 1), text: '', from_id: -5, ...item })),
  }));
  const read = vkRecapVerifier({ request }, 5, new AbortController().signal, async () => true);
  const items = [1, 2, 3, 4, 5, 6].map((id) => ({
    ...source(id),
    authorId: 'vk:-5',
    text: 'Мем «а / б»',
    role: 'assistant' as const,
    publishedPhoto: 'photo-5_18_key',
  }));
  expect((await read(chat, items, () => true)).map((x) => x.outcome)).toEqual([
    'confirmed',
    ...Array(5).fill('mismatch'),
  ]);
});
