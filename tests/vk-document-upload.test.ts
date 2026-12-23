import { expect, test, vi } from 'vitest';
import type { VkApiCall } from '../src/channels/vk/api';
import { uploadVkDocument } from '../src/channels/vk/document-upload';

const target = 2000000004;
const file = { name: 'document.pdf', bytes: Buffer.from('%PDF-1.4\nМАЯК-42\n%%EOF') } as const;
function setup(url = 'https://pu.vk.ru/fixture?_sig=test') {
  return vi.fn<VkApiCall>(async (method) => {
    if (method === 'docs.getMessagesUploadServer') return { upload_url: url };
    if (method === 'docs.save')
      return { type: 'doc', doc: { id: 77, owner_id: -42, access_key: 'abc' } };
    throw Error('unexpected');
  });
}
test('прямой multipart для VK сохраняет байты, имя, тип и получает ключ перед docs.save', async () => {
  const call = setup();
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const req = new Request(input, init);
    expect(req.method).toBe('POST');
    expect(req.redirect).toBe('error');
    const form = await req.formData();
    expect(Array.from(form.keys())).toEqual(['file']);
    const upload = form.get('file') as File;
    expect(upload.type).toBe('application/pdf');
    expect(upload.name).toBe(file.name);
    expect(Buffer.from(await upload.arrayBuffer())).toEqual(file.bytes);
    return Response.json({ file: 'temporary' });
  });
  expect(await uploadVkDocument(call, target, file, undefined, request)).toBe('doc-42_77_abc');
  expect(request).toHaveBeenCalledTimes(1);
  expect(call.mock.calls.map((v) => v.slice(0, 2))).toEqual([
    ['docs.getMessagesUploadServer', { type: 'doc', peer_id: target }],
    ['docs.save', { title: file.name, file: 'temporary' }],
  ]);
});
test('TXT передан целиком с точным размером, отказ загрузчика остаётся в шлюзе', async () => {
  const bytes = Buffer.from('Смета 199\n'.repeat(1450));
  const call = setup();
  const report = vi.fn();
  let length = 0;
  await expect(
    uploadVkDocument(
      call,
      target,
      { name: 'document.txt', bytes },
      undefined,
      async (input, init) => {
        const req = new Request(input, init);
        const raw = Buffer.from(await req.clone().arrayBuffer());
        const part = (await req.formData()).get('file') as File;
        expect(part.type).toBe('text/plain');
        expect(Buffer.from(await part.arrayBuffer()).equals(bytes)).toBe(true);
        expect(Number(req.headers.get('content-length'))).toBe(raw.length);
        const boundary = req.headers.get('content-type')!.split('boundary=')[1];
        expect(raw.toString().endsWith('--' + boundary + '--\r\n')).toBe(true);
        length = raw.length;
        return Response.json({
          error: 'no_file_no_tmp_dir',
          error_descr: 'hidden url',
          file: 'unsafe',
        });
      },
      report,
    ),
  ).rejects.toThrow(/^vk_document_upload$/);
  expect(length).toBeGreaterThan(bytes.length);
  expect(report.mock.calls).toEqual([[{ stage: 'transfer', reason: 'ambiguous_key' }]]);
  expect(call).toHaveBeenCalledTimes(1);
});
test.each([
  { error: 'no_file', response: { file: 'key' } },
  { error: 'no_file', response: null },
  { response: { error: 'no_file' }, file: 'key' },
  { error: 'no_file', another: 'unknown' },
  { response: { file: 'key', error: 'no_file' } },
  { response: { file: '', error: 'invalid' } },
  { error: 'bad', file: 'unsafe' },
  {},
  { file: 123 },
])('без подтверждённого ключа VK не вызывается docs.save, случай %#', async (data) => {
  const call = setup();
  await expect(
    uploadVkDocument(call, target, file, undefined, async () => Response.json(data)),
  ).rejects.toThrow(/^vk_document_upload$/);
  expect(call).toHaveBeenCalledTimes(1);
});
test.each([
  'https://pu.vk.ru.evil.test/file',
  'http://pu.vk.ru/file',
  'https://vk.ru@test.invalid/file',
  'https://pu.vk.ru:42/',
  'https://127.0.0.1/file',
])('не отдавать документ стороннему узлу, случай %#', async (url) => {
  const post = vi.fn<typeof fetch>();
  await expect(uploadVkDocument(setup(url), target, file, undefined, post)).rejects.toThrow(
    /^vk_document_upload$/,
  );
  expect(post).not.toHaveBeenCalled();
});
test('по истечении срока шлюз различает таймаут и отказ VK, не сохраняет файл', async () => {
  const stop = new AbortController();
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(stop.signal);
  const report = vi.fn();
  const call = setup();
  try {
    await expect(
      uploadVkDocument(
        call,
        target,
        file,
        undefined,
        async () => {
          stop.abort();
          throw new Error('private');
        },
        report,
      ),
    ).rejects.toThrow(/^vk_document_upload$/);
    expect(report.mock.calls).toEqual([[{ stage: 'transfer', reason: 'timeout' }]]);
    expect(call).toHaveBeenCalledOnce();
  } finally {
    timer.mockRestore();
  }
});
test('отмена после передачи документа не запускает сохранение', async () => {
  const stop = new AbortController();
  const call = setup();
  await expect(
    uploadVkDocument(call, target, file, stop.signal, async () => {
      stop.abort();
      return Response.json({ file: 'temporary' });
    }),
  ).rejects.toThrow(/^vk_document_upload$/);
  expect(call).toHaveBeenCalledTimes(1);
});
test('не повторять сохранение при потере ответа VK, не показывать адрес и секрет', async () => {
  const call = setup()
    .mockImplementationOnce(async () => ({ upload_url: 'https://pu.vk.com/file' }))
    .mockRejectedValueOnce(Error('temporary secret'));
  const report = vi.fn();
  await expect(
    uploadVkDocument(
      call,
      target,
      file,
      undefined,
      async () => Response.json({ response: { file: 'temporary' } }),
      report,
    ),
  ).rejects.toThrow(/^vk_document_upload$/);
  expect(report.mock.calls).toEqual([[{ stage: 'save', reason: 'api' }]]);
  expect(call).toHaveBeenCalledTimes(2);
});

test.each([
  [file, { error: 'no_file' }],
  [{ name: 'document.txt', bytes: Buffer.from('Чай и кофе\nМАЯК-42') }, { error: 'no_file' }],
  [
    { name: 'document.txt', bytes: Buffer.from('Файл') },
    { response: { error: 'no_file_no_tmp_dir', error_descr: 'пусто' } },
  ],
] as const)('явный отказ, второй адрес и ровно одно сохранение %#', async (doc, refusal) => {
  const call = setup('https://second.vk.ru/2').mockResolvedValueOnce({
    upload_url: 'https://first.vk.com/1',
  });
  const report = vi.fn();
  const post = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(refusal))
    .mockResolvedValueOnce(Response.json({ file: 'accepted' }));
  expect(await uploadVkDocument(call, target, doc, undefined, post, report)).toBe('doc-42_77_abc');
  expect(post.mock.calls.map(([u]) => String(u))).toEqual([
    'https://first.vk.com/1',
    'https://second.vk.ru/2',
  ]);
  expect(post.mock.calls[0]![1]!.body).toEqual(post.mock.calls[1]![1]!.body);
  expect(new Headers(post.mock.calls[0]![1]!.headers).get('connection')).toBe('close');
  expect(post.mock.calls[0]![1]!.signal).toBe(post.mock.calls[1]![1]!.signal);
  expect(call.mock.calls.map(([method, args]) => [method, args])).toEqual([
    ['docs.getMessagesUploadServer', { type: 'doc', peer_id: target }],
    ['docs.getMessagesUploadServer', { type: 'doc', peer_id: target }],
    ['docs.save', { file: 'accepted', title: doc.name }],
  ]);
  expect(report).not.toHaveBeenCalled();
});
test('второй явный отказ завершает передачу, в журнале одна причина', async () => {
  const call = setup(),
    report = vi.fn();
  const post = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: 'no_file' }))
    .mockResolvedValueOnce(Response.json({ error: 'no_file_no_tmp_dir' }));
  await expect(uploadVkDocument(call, target, file, undefined, post, report)).rejects.toThrow(
    /^vk_document_upload$/,
  );
  expect(report.mock.calls).toEqual([[{ stage: 'transfer', reason: 'no_file_no_tmp_dir' }]]);
  expect(post).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenCalledTimes(2);
});
test.each(['отмена', 'доступ', 'адрес', 'связь', 'тайм-аут'])(
  'нет второго POST при отказе, если изменились условия — %s',
  async (mode) => {
    const call = setup(
      mode === 'адрес' ? 'https://fake.example/' : 'https://other.vk.ru/',
    ).mockResolvedValueOnce({ upload_url: 'https://first.vk.ru/' });
    const stop = new AbortController(),
      limit = new AbortController();
    const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal);
    let active = true;
    const post = vi.fn<typeof fetch>(async () => {
      if (mode === 'связь') throw Error('no_file');
      if (mode === 'отмена') stop.abort();
      if (mode === 'доступ') active = false;
      if (mode === 'тайм-аут') limit.abort();
      return Response.json({ error: 'no_file' });
    });
    try {
      await expect(
        uploadVkDocument(call, target, file, stop.signal, post, undefined, () => active),
      ).rejects.toThrow(/^vk_document_upload$/);
      expect(post).toHaveBeenCalledOnce();
      expect(call).toHaveBeenCalledTimes(mode === 'адрес' ? 2 : 1);
      expect(timer.mock.calls).toEqual([[25000]]);
    } finally {
      timer.mockRestore();
    }
  },
);

function disconnected() {
  const cause = Object.assign(Error('secret'), { code: 'UND_ERR_SOCKET' });
  return new TypeError('private URL', { cause });
}

test.each([file, { name: 'document.txt', bytes: Buffer.from('Проверка связи') }] as const)(
  'обрыв до ключа, тот же файл и срок, повторная проверка прав для $name',
  async (doc) => {
    const call = setup('https://second.vk.ru/2').mockResolvedValueOnce({
      upload_url: 'https://first.vk.com/1',
    });
    const allow = vi.fn(async () => true);
    const post = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(disconnected())
      .mockResolvedValueOnce(new Response('\uFEFF{"response":{"file":"key+&="}}'));
    const report = vi.fn();
    expect(
      await uploadVkDocument(call, target, doc, undefined, post, report, undefined, allow),
    ).toBe('doc-42_77_abc');
    expect(allow).toHaveBeenCalledOnce();
    expect(post.mock.calls.map(([url]) => String(url))).toEqual([
      'https://first.vk.com/1',
      'https://second.vk.ru/2',
    ]);
    expect(post.mock.calls[0]![1]!.body).toBe(post.mock.calls[1]![1]!.body);
    expect(post.mock.calls[0]![1]!.signal).toBe(post.mock.calls[1]![1]!.signal);
    expect(call.mock.calls.map(([method, params]) => [method, params])).toEqual([
      ['docs.getMessagesUploadServer', { type: 'doc', peer_id: target }],
      ['docs.getMessagesUploadServer', { type: 'doc', peer_id: target }],
      ['docs.save', { title: doc.name, file: 'key+&=' }],
    ]);
    expect(report).not.toHaveBeenCalled();
  },
);

test.each([404, 500, 502, 503, 504])(
  'HTTP %i со страницей ошибки до ключа допускает вторую передачу и одно сохранение',
  async (status) => {
    const call = setup().mockResolvedValueOnce({ upload_url: 'https://first.vk.ru/before' });
    const post = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('<!DOCTYPE html><html>Ошибка шлюза</html>', { status }))
      .mockResolvedValueOnce(Response.json({ file: 'key+&=' }));
    const allow = vi.fn(async () => true);
    expect(
      await uploadVkDocument(call, target, file, undefined, post, undefined, undefined, allow),
    ).toBe('doc-42_77_abc');
    expect(allow).toHaveBeenCalledOnce();
    expect(post.mock.calls.map(([url]) => String(url))).toEqual([
      'https://first.vk.ru/before',
      'https://pu.vk.ru/fixture?_sig=test',
    ]);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]!.body).toBe(post.mock.calls[1]![1]!.body);
    expect(call.mock.calls.filter(([method]) => method === 'docs.save')).toHaveLength(1);
  },
);

test.each([404, 500, 502, 503])(
  'пустой HTTP %i допускает ровно один повтор, диагностика содержит окончательный код',
  async (status) => {
    const call = setup(),
      report = vi.fn();
    const post = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(new Response('secret', { status: 403 }));
    await expect(uploadVkDocument(call, target, file, undefined, post, report)).rejects.toThrow(
      /^vk_document_upload$/,
    );
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]?.body).toBe(post.mock.calls[1]![1]?.body);
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'docs.getMessagesUploadServer',
      'docs.getMessagesUploadServer',
    ]);
    expect(report.mock.calls).toEqual([[{ stage: 'transfer', reason: 'http', httpStatus: 403 }]]);
  },
);

test.each([404, 500, 502, 503, 504])(
  'спорный ключ и HTTP %i не дают повторить загрузку',
  async (status) => {
    const call = setup(),
      report = vi.fn();
    const post = vi.fn<typeof fetch>(
      async () => new Response('<html>{"\\u0066ile":"secret"}</html>', { status }),
    );
    await expect(uploadVkDocument(call, target, file, undefined, post, report)).rejects.toThrow(
      /^vk_document_upload$/,
    );
    expect(post).toHaveBeenCalledOnce();
    expect(report.mock.calls).toEqual([
      [{ stage: 'transfer', reason: 'ambiguous_key', httpStatus: status }],
    ]);
  },
);

test.each([
  ['gateway_timeout', 'gateway_timeout'],
  ['no_file', 'interrupted'],
  ['interrupted', 'no_file_no_tmp_dir'],
  ['interrupted', 'interrupted'],
])('единый предел двух POST при %s и %s', async (first, second) => {
  const replies = [first, second];
  const call = setup();
  const report = vi.fn();
  const post = vi.fn<typeof fetch>(async () => {
    const value = replies.shift();
    if (value === 'gateway_timeout') return new Response('<html>timeout</html>', { status: 504 });
    if (value === 'interrupted') throw disconnected();
    return Response.json({ error: value, error_descr: 'https://secret.invalid/' });
  });
  await expect(uploadVkDocument(call, target, file, undefined, post, report)).rejects.toThrow(
    /^vk_document_upload$/,
  );
  expect(post).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenCalledTimes(2);
  expect(report.mock.calls).toEqual([
    [
      {
        stage: 'transfer',
        reason: second,
        ...(second === 'gateway_timeout' && { httpStatus: 504 }),
      },
    ],
  ]);
});

test.each([
  ['ambiguous_key', () => new Response('secret', { status: 503 })],
  ['http', () => new Response(null, { status: 413 })],
  ['ambiguous_key', () => Response.json({ file: 'secret' }, { status: 504 })],
  ['ambiguous_key', () => new Response('<html>{"file":"secret"}</html>', { status: 504 })],
  ['redirect', () => Response.redirect('https://pu.vk.com/secret')],
  ['oversize', () => new Response('x'.repeat(65537))],
  ['empty', () => new Response(null)],
  ['invalid_json', () => new Response('{"file":"secret"')],
  [
    'invalid_json',
    () =>
      new Response(
        Buffer.concat([Buffer.from('{"file":"'), Buffer.from([255]), Buffer.from('"}')]),
      ),
  ],
  ['missing_key', () => Response.json({})],
  ['invalid_key', () => Response.json({ file: 1 })],
  ['ambiguous_key', () => Response.json({ file: 'secret', error: 'no_file' })],
  ['ambiguous_key', () => new Response('{"file":"secret","\\u0066ile":"","error":"no_file"}')],
  ['ambiguous_key', () => new Response('{"file":"key1","file":"key2"}')],
  ['rejected', () => Response.json({ error: 'https://secret.invalid' })],
  [
    'network',
    () => {
      throw Error('unexpected secret');
    },
  ],
  [
    'ambiguous_key',
    () =>
      new Response(
        new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(Buffer.from('{"file":"secret"}'));
          },
          pull(ctrl) {
            ctrl.error(disconnected());
          },
        }),
      ),
  ],
] as const)('причина %s не разрешает второй POST, случай %#', async (reason, response) => {
  const call = setup();
  const report = vi.fn();
  let status = 0;
  const post = vi.fn<typeof fetch>(async () => {
    const value = response();
    status = value.status;
    return value;
  });
  await expect(uploadVkDocument(call, target, file, undefined, post, report)).rejects.toThrow(
    /^vk_document_upload$/,
  );
  expect(post).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledOnce();
  expect(report.mock.calls).toEqual([
    [{ stage: 'transfer', reason, ...(status >= 400 && { httpStatus: status }) }],
  ]);
});

test.each(['отмена', 'доступ', 'срок', 'отзыв после второго адреса'])(
  'обрыв без второго POST — %s',
  async (mode) => {
    const stop = new AbortController();
    const limit = new AbortController();
    const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal);
    let active = true;
    const call = setup()
      .mockResolvedValueOnce({ upload_url: 'https://pu.vk.com/1' })
      .mockImplementationOnce(async () => {
        active = false;
        return { upload_url: 'https://pu.vk.com/2' };
      });
    const post = vi.fn<typeof fetch>().mockRejectedValue(disconnected());
    try {
      await expect(
        uploadVkDocument(
          call,
          target,
          file,
          stop.signal,
          post,
          undefined,
          () => active,
          async () => {
            if (mode === 'отмена') stop.abort();
            if (mode === 'срок') limit.abort();
            return mode !== 'доступ';
          },
        ),
      ).rejects.toThrow(/^vk_document_upload$/);
      expect(post).toHaveBeenCalledOnce();
      expect(call).toHaveBeenCalledTimes(mode === 'отзыв после второго адреса' ? 2 : 1);
      expect(timer.mock.calls).toEqual([[25000]]);
    } finally {
      timer.mockRestore();
    }
  },
);

test.each([404, 500])(
  'HTTP %i не разрешает повтор при отзыве доступа или неясной квитанции',
  async (status) => {
    for (const body of [
      null,
      '{"file":"secret"}',
      '{"file":"incomplete',
      '<html>{"file":"secret"}</html>',
      'not html',
    ]) {
      const call = setup();
      const report = vi.fn();
      const allow = vi.fn(async () => false);
      const post = vi.fn<typeof fetch>(async () => new Response(body, { status }));
      await expect(
        uploadVkDocument(call, target, file, undefined, post, report, undefined, allow),
      ).rejects.toThrow();
      expect(allow).toHaveBeenCalledTimes(body === null ? 1 : 0);
      expect(post).toHaveBeenCalledOnce();
      expect(call).toHaveBeenCalledOnce();
      expect(report.mock.calls[0]![0].reason).toBe(body === null ? 'access' : 'ambiguous_key');
    }
  },
);
