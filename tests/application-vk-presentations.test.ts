import { selectDocument } from './helpers/document-operation';
import { documentUsage } from './helpers/document-usage';
import { readFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { answer, fixture, group, mention, peer } from './helpers/application-response-fixture';
import type { DocumentOutput } from '../src/contracts/message-document';
import { readDocument } from '../src/documents/reader';

const greenPhoto =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=';
function frames(count: number, picture?: { kind: string; description: string }) {
  return {
    title: 'Практикум',
    slides: Array.from({ length: count }, (_, idx) => ({
      title: 'Редактируемый заголовок ' + (idx + 1),
      bullets: ['Контрольный факт ' + (idx + 1)],
      ...(idx === 1 && picture && { illustration: picture }),
    })),
  };
}

test('тема без файла отправляет PPTX с фото и сверяет оба вложения после потери квитанции', async () => {
  const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
    async () => 'doc-' + group + '_20',
  );
  const uploadPhoto = vi.fn<(peer: number, file: unknown) => Promise<string>>(
    async () => 'photo-' + group + '_21',
  );
  const search = vi.fn(async () => ({
    kind: 'found' as const,
    mediaType: 'image/png' as const,
    base64: greenPhoto,
    source: 'https://example.test/cassini-original',
  }));
  const generate = vi.fn();
  const app = await fixture({
    documentFetch: vi.fn(),
    uploadDocument: upload,
    uploadReplyPhoto: uploadPhoto,
    presentationImages: { search, generate },
  });
  try {
    documentUsage(app, peer, 30, true);
    selectDocument(app, {
      operation: 'presentation',
      slides: 4,
      webPhotos: true,
      attachPhoto: true,
    });
    app.complete
      .mockResolvedValueOnce({ ...answer, text: JSON.stringify(frames(2)) })
      .mockResolvedValueOnce({
        ...answer,
        text: JSON.stringify(frames(4, { kind: 'search', description: 'Кассини, кадр Сатурна' })),
      });
    app.failSend((text) => (text === 'Готова презентация.' ? 'unknownAfterDelivery' : undefined));
    const asked = app.submit(
      mention +
        ' Сделай презентацию на четыре слайда о «Кассини». Найди снимок Сатурна для второго слайда и покажи в сообщении.',
    );
    const trace = await app.trace(asked, 7000);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls).toHaveLength(1);
    expect(generate).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(uploadPhoto).toHaveBeenCalledWith(peer, expect.objectContaining({ base64: greenPhoto }));
    expect(
      Buffer.from(upload.mock.calls[0]![1].bytes).includes(Buffer.from('ppt/slides/slide4.xml')),
    ).toBe(true);
    expect(app.sends.at(-1)).toMatchObject({
      peer_id: peer,
      reply_message: { conversation_message_id: asked },
      attachments: [{ type: 'doc' }, { type: 'photo' }],
      text: 'Готова презентация.',
    });
  } finally {
    await app.close();
  }
});

test.runIf(process.env.TEST_DOCUMENT_READER === '1')(
  'по лекции с рисунком PPTX читается независимо',
  async () => {
    const lecture = await readFile(new URL('./fixtures/documents/deadlines.pptx', import.meta.url));
    const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_35',
    );
    const app = await fixture({
      documentFetch: async () => new Response(new Uint8Array(lecture)),
      uploadDocument: upload,
      presentationImages: { generate: vi.fn(), search: vi.fn() },
    });
    try {
      selectDocument(app, { operation: 'presentation', slides: 4 });
      app.complete
        .mockImplementationOnce(async (request) => {
          expect(request.messages[0]?.text).toContain('20 августа');
          return { ...answer, text: 'Срок с четвёртого слайда — 20 августа.' };
        })
        .mockImplementationOnce(async (request) => {
          expect(request.messages[0]?.text).toContain('20 августа');
          return {
            ...answer,
            text: JSON.stringify(frames(4, { kind: 'document', description: 'красный мост' })),
          };
        });
      const asked = app.submit(
        mention +
          ' Сделай презентацию на четыре слайда по лекции. Вставь рисунок из документа на второй слайд.',
        41,
        undefined,
        peer,
        false,
        undefined,
        [
          {
            type: 'doc',
            doc: {
              id: 4,
              owner_id: 41,
              ext: 'pptx',
              title: 'Лекция.pptx',
              url: 'https://docs.vk.ru/4',
            },
          },
        ],
      );
      const trace = await app.trace(asked, 16_000);
      expect(trace.payload.publication.status).toBe('delivered');
      const saved = await readDocument(upload.mock.calls[0]![1], new AbortController().signal);
      expect(saved).toMatchObject({
        kind: 'read',
        parts: expect.arrayContaining([
          expect.objectContaining({ text: expect.stringContaining('Редактируемый заголовок 4') }),
        ]),
        images: [expect.objectContaining({ location: expect.stringContaining('2') })],
      });
    } finally {
      await app.close();
    }
  },
  30_000,
);

test.runIf(process.env.TEST_DOCUMENT_READER === '1')(
  'по ответу на лекцию сохраняет фото участника, рисунок из документа и новый рисунок на своих слайдах',
  async () => {
    const lecture = await readFile(new URL('./fixtures/documents/deadlines.pptx', import.meta.url));
    const received = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_40',
    );
    const generate = vi.fn(async () => ({
      kind: 'generated' as const,
      mediaType: 'image/png' as const,
      base64: greenPhoto,
    }));
    const search = vi.fn();
    const app = await fixture({
      documentFetch: async () => new Response(new Uint8Array(lecture)),
      photoFetch: async () =>
        new Response(new Uint8Array(Buffer.from(greenPhoto, 'base64')), {
          headers: { 'Content-Type': 'image/png' },
        }),
      presentationImages: { generate, search },
      uploadDocument: received,
    });
    try {
      const original = app.submit('Лекция с рисунком', 73, undefined, peer, false, undefined, [
        {
          type: 'doc',
          doc: { id: 90, owner_id: 73, title: 'Лекция.pptx', url: 'https://docs.vk.ru/90' },
        },
      ]);
      await app.journaled(original);
      const plan = frames(4);
      const slides = plan.slides.map((slide, i) => ({
        ...slide,
        ...(i === 1
          ? { illustration: { kind: 'photo', description: 'Фото лодки' } }
          : i === 2
            ? { illustration: { kind: 'document', description: 'Рисунок моста' } }
            : i === 3
              ? { illustration: { kind: 'generate', description: 'Маяк в тумане' } }
              : {}),
      }));
      app.complete
        .mockResolvedValueOnce({ ...answer, text: 'Решение 20 августа.' })
        .mockResolvedValueOnce({ ...answer, text: JSON.stringify({ ...plan, slides }) });
      const message = app.submit(
        '[club314|Пенёк] /презентация 1 Сделай презентацию на 4 слайда по лекции. Фото лодки на слайд 2, рисунок из документа на слайд 3. Нарисуй маяк в тумане для слайда 4.',
        41,
        app.message(original),
        peer,
        false,
        undefined,
        [
          {
            type: 'photo',
            photo: {
              id: 9,
              owner_id: 41,
              sizes: [{ width: 1, height: 1, url: 'https://photo.userapi.com/boat.png' }],
            },
          },
        ],
      );
      expect((await app.trace(message, 17_000)).payload.publication.status).toBe('delivered');
      expect(generate).toHaveBeenCalledWith(
        expect.objectContaining({ slide: 4, description: 'Маяк в тумане' }),
      );
      expect(search).not.toHaveBeenCalled();
      expect(received).toHaveBeenCalledTimes(1);
      const parsed = await readDocument(received.mock.calls[0]![1], new AbortController().signal);
      expect(parsed).toMatchObject({
        kind: 'read',
        images: [
          expect.objectContaining({ location: 'Слайд 2', base64: greenPhoto }),
          expect.objectContaining({ location: 'Слайд 3' }),
          expect.objectContaining({ location: 'Слайд 4', base64: greenPhoto }),
        ],
      });
    } finally {
      await app.close();
    }
  },
  30_000,
);

test.each([16_000, 1_000_000])(
  'веб-поиск находит один исходник для слайда и чата, запрошенный источник остаётся в PPTX, окно %i',
  async (modelContextTokens) => {
    const { default: sharp } = await import('sharp');
    const { webSearch } = await import('../src/web-search/search');
    const url = 'https://gallery.example/cassini-original';
    const image = 'https://gallery.example/saturn.png';
    const bytes = await sharp({
      create: { width: 400, height: 400, channels: 3, background: '#646670' },
    })
      .png()
      .toBuffer();
    const primary = vi.fn(async () => [{ url, title: 'Сатурн', excerpt: '', imageUrl: image }]);
    const backup = vi.fn();
    const uploadDocument = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_30',
    );
    const uploadReplyPhoto = vi.fn(async () => 'photo-' + group + '_31');
    const generateImage = vi.fn();
    const app = await fixture({
      documentFetch: vi.fn(),
      uploadDocument,
      uploadReplyPhoto,
      generateImage,
      modelContextTokens,
      webSearch: webSearch({
        serper: primary,
        tavily: backup,
        read: async (href) =>
          href === image
            ? { kind: 'ok', url: image, type: 'image/png', body: bytes }
            : {
                kind: 'ok',
                url,
                type: 'text/html',
                body: Buffer.from(
                  '<link rel="license" href="https://creativecommons.org/publicdomain/zero/1.0/"><meta property="og:image" content="' +
                    image +
                    '"><p>Снимок Сатурна.</p>',
                ),
              },
      }),
    });
    try {
      const deck = JSON.stringify(frames(4, { kind: 'search', description: 'Сатурн Кассини' }));
      for (const credit of ['', ' Укажи на слайде источник.']) {
        selectDocument(app, {
          operation: 'presentation',
          slides: 4,
          webPhotos: true,
          attachPhoto: true,
          links: credit ? 'slides' : 'none',
        });
        app.complete
          .mockResolvedValueOnce({ ...answer, text: JSON.stringify(frames(2)) })
          .mockResolvedValueOnce({ ...answer, text: deck });
        const id = app.submit(
          mention +
            ' Сделай презентацию на четыре слайда. Найди снимок Сатурна для второго слайда и покажи в сообщении.' +
            credit,
        );
        await app.trace(id);
        expect(uploadDocument).toHaveBeenCalledTimes(credit ? 2 : 1);
        const file = uploadDocument.mock.calls.at(-1)?.[1];
        expect(file?.replyPhoto?.base64).toBeTruthy();
        expect(Buffer.from(file!.bytes).includes(Buffer.from(url))).toBe(Boolean(credit));
        expect(app.sends.at(-1)?.attachments).toMatchObject([{ type: 'doc' }, { type: 'photo' }]);
        expect(app.sends.at(-1)?.text).not.toContain(url);
      }
      expect(uploadReplyPhoto).toHaveBeenCalledTimes(2);
      expect(primary).toHaveBeenCalledTimes(2);
      expect(backup).not.toHaveBeenCalled();
      expect(generateImage).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
);

test('берёт фото из выбранной через «Ответить» реплики и встраивает WebP в PPTX', async () => {
  const [{ default: sharp }, { photoAttachment, photoResponse }] = await Promise.all([
    import('sharp'),
    import('./helpers/vk-photos'),
  ]);
  const webp = await sharp({
    create: { width: 8, height: 8, channels: 3, background: '#335599' },
  })
    .webp()
    .toBuffer();
  const expected = await sharp(webp).png().toBuffer();
  const photoFetch = vi.fn(async (url: string | URL | Request) =>
    String(url).includes('/51.webp')
      ? new Response(new Uint8Array(webp), { headers: { 'content-type': 'image/webp' } })
      : photoResponse(),
  );
  const uploadDocument = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
    async () => 'doc-' + group + '_51',
  );
  const app = await fixture({ documentFetch: vi.fn(), photoFetch, uploadDocument });
  try {
    const chosen = app.submit('Первое фото', 73, undefined, peer, false, undefined, [
      photoAttachment(51, 'https://sun9.userapi.com/51.webp'),
    ]);
    const other = app.submit('Следующее фото', 73, undefined, peer, false, undefined, [
      photoAttachment(52),
    ]);
    await app.journaled(other);
    selectDocument(app, { operation: 'presentation', slides: 4, usePhoto: true });
    app.complete.mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify(frames(4, { kind: 'photo', description: 'Выбранное фото' })),
    });
    const id = app.submit(
      mention + ' Сделай презентацию на четыре слайда. Поставь это фото на второй слайд.',
      41,
      app.message(chosen),
    );
    expect((await app.trace(id, 6500)).payload.publication.status).toBe('delivered');
    const file = uploadDocument.mock.calls[0]![1];
    expect(Buffer.from(file.bytes).includes(expected)).toBe(true);
    expect(photoFetch).toHaveBeenCalledTimes(1);
    expect(String(photoFetch.mock.calls[0]![0])).toContain('/51.webp');
  } finally {
    await app.close();
  }
});
