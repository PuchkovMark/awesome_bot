import { expect, test, vi } from 'vitest';
import { vkMessagePhoto } from '../src/channels/vk/message-photo';
import type { ConnectionScope } from '../src/contracts/lifecycle';
import { maxMessageImageBytes } from '../src/contracts/message-image';
import { photoAttachment, photoResponse, testPhotoBytes } from './helpers/vk-photos';

const peer = 2_000_000_041;
const scope = { chatId: `vk:${peer}`, generation: 7 } as unknown as ConnectionScope;
const source = { messageId: '7', timestamp: 1000, userId: 'vk:42', attachmentCount: 1 } as const;
const question = { messageId: '8', timestamp: 2000, userId: 'vk:43' } as const;
const parent = {
  peer_id: peer,
  conversation_message_id: 7,
  date: 1,
  from_id: 42,
  attachments: [photoAttachment(5)],
};
const row = {
  peer_id: peer,
  conversation_message_id: 8,
  date: 2,
  from_id: 43,
  reply_message: { conversation_message_id: 7, date: 1, from_id: 42 },
};
const guard = { signal: new AbortController().signal, isCurrent: () => true };

test('находит в нужной беседе одну актуальную копию того же фото и скачивает её без ключа VK', async () => {
  const request = vi.fn(async () => ({
    items: [
      { ...parent, peer_id: peer + 1, attachments: [photoAttachment(7)] },
      row,
      { ...parent, attachments: [photoAttachment(5, 'https://sun8.userapi.com/fresh.png')] },
    ],
  }));
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const found = await vkMessagePhoto({ request }, fetch)(scope, question, source, '42:5', guard);
  expect(request).toHaveBeenCalledWith(
    'messages.getByConversationMessageId',
    {
      peer_id: peer,
      conversation_message_ids: '8,7',
    },
    expect.any(Object),
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(found.kind).toBe('found');
  if (found.kind !== 'found') throw Error();
  expect(await found.download()).toEqual({ mediaType: 'image/png', base64: testPhotoBytes[0] });
  expect(fetch).toHaveBeenCalledWith(new URL('https://sun8.userapi.com/fresh.png'), {
    signal: expect.any(AbortSignal),
    redirect: 'error',
    credentials: 'omit',
  });
});

test('при задержке одной копии открывает другую копию выбранного фото в общем сроке', async () => {
  const file = photoAttachment(5);
  const attachment = {
    ...file,
    photo: {
      ...file.photo,
      sizes: [
        ...file.photo.sizes,
        { width: 800, height: 516, url: 'https://sun9.userapi.com/slow.png' },
      ],
    },
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockImplementationOnce(async () => photoResponse());
  const read = vkMessagePhoto(
    {
      request: async () => ({ items: [row, { ...parent, attachments: [attachment] }] }),
    },
    fetch,
  );
  const found = await read(scope, question, source, '42:5', guard);
  if (found.kind !== 'found') throw Error();
  expect(await found.download()).toMatchObject({ base64: testPhotoBytes[0] });
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/slow.png',
    '/5.png',
  ]);
});

test.each([
  [[], 'question_unavailable'],
  [[row, { ...parent, peer_id: peer + 1 }], 'photo_unavailable'],
  [[row, { ...parent, from_id: 54 }], 'photo_unavailable'],
  [[row, { ...parent, date: 0 }], 'photo_unavailable'],
  [[row, { ...parent, deleted: 1 }], 'photo_unavailable'],
  [[row, { ...parent, attachments: [photoAttachment(6)] }], 'photo_unavailable'],
  [[row, { ...parent, attachments: [{ type: 'doc' }] }], 'photo_unavailable'],
  [
    [{ ...row, reply_message: { ...row.reply_message, peer_id: peer + 1 } }, parent],
    'photo_unavailable',
  ],
] as const)('отклоняет несовпадающий или недоступный источник, исход %s', async (items, kind) => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const read = vkMessagePhoto({ request: async () => ({ items }) }, fetch);
  expect((await read(scope, question, source, '42:5', guard)).kind).toBe(kind);
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  'http://sun9.userapi.com/photo.png',
  'https://userapi.com.example.test/photo.png',
  'https://secret@sun9.userapi.com/photo.png',
  'https://127.0.0.1/photo.png',
])('не загружает ссылку на произвольный сервер %s', async (url) => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const read = vkMessagePhoto(
    {
      request: async () => ({
        items: [row, { ...parent, attachments: [photoAttachment(5, url)] }],
      }),
    },
    fetch,
  );
  const result = await read(scope, question, source, '42:5', guard);
  expect(result.kind).toBe('photo_unavailable');
  expect(fetch).not.toHaveBeenCalled();
});

test.each(['размер', 'формат', 'тип ответа', 'статус', 'тайм-аут'])(
  'считает фактическое тело, проверяет изображение и ограничивает время: %s',
  async (failure) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      if (failure === 'размер') return new Response(new Uint8Array(maxMessageImageBytes + 1));
      if (failure === 'формат')
        return new Response('HTML', { headers: { 'content-type': 'image/png' } });
      if (failure === 'тип ответа')
        return new Response(Buffer.from(testPhotoBytes[0], 'base64'), {
          headers: { 'content-type': 'text/html' },
        });
      if (failure === 'статус') return new Response(null, { status: 404 });
      return new Promise(() => {});
    });
    const found = await vkMessagePhoto({ request: async () => ({ items: [row, parent] }) }, fetch)(
      scope,
      question,
      source,
      '42:5',
      guard,
    );
    if (found.kind !== 'found') throw Error();
    expect(await found.download()).toBeNull();
  },
);

test('в серии сверяет весь состав, сохраняет пропуски и один раз получает повторное фото', async () => {
  const attachments = [
    photoAttachment(5),
    photoAttachment(6, 'https://example.test/private'),
    photoAttachment(5),
    photoAttachment(7),
  ];
  const request = vi.fn(async () => ({ items: [row, { ...parent, attachments }] }));
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const lookup = vkMessagePhoto({ request }, fetch);
  const album = { ...source, attachmentCount: attachments.length };
  const refs = ['42:5', '42:6', '42:5', '42:7'];
  for (const changed of [refs.slice(1), refs.toReversed(), ['42:5', null, '42:5', '42:7']])
    expect((await lookup(scope, question, album, changed, guard)).kind).toBe('photo_unavailable');
  const found = await lookup(scope, question, album, refs, guard);
  expect(fetch).not.toHaveBeenCalled();
  if (found.kind !== 'album') throw Error();
  expect(found.references).toEqual(refs);
  expect((await found.download()).map((image) => !!image)).toEqual([true, false, true, true]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('различает старую запись о серии, девять снимков и превышение до загрузки', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const count of [2, 9, 10]) {
    const attachments = Array.from({ length: count }, (_, i) => photoAttachment(20 + i));
    const lookup = vkMessagePhoto(
      { request: async () => ({ items: [row, { ...parent, attachments }] }) },
      fetch,
    );
    expect(
      (await lookup(scope, question, { ...source, attachmentCount: count }, [], guard)).kind,
    ).toBe(count === 10 ? 'multiple_photos' : 'album');
    expect(
      (await lookup(scope, question, { ...source, attachmentCount: count + 1 }, [], guard)).kind,
    ).toBe('photo_unavailable');
  }
  expect(fetch).not.toHaveBeenCalled();
});
