import { expect, test, vi } from 'vitest';
import { safeVoiceChange } from '../src/gateway/inbound';
import { toolCall } from './helpers/application-chat-actions';
import { answer, fixture, peer, until } from './helpers/application-response-fixture';
import {
  mockVoice,
  recording,
  submitVoice,
  row,
  response,
  hideVoice,
} from './helpers/recorded-voice';

test('в фоне распознаём каждое вложение один раз, готовый текст не скачиваем', async () => {
  const voice = mockVoice();
  const app = await fixture({ voice });
  try {
    const id = app.submit('Подпись', 41, undefined, peer, false, undefined, [
      recording('В неделе семь дней.'),
      recording(undefined, 23),
    ]);
    await until(() => expect(row(app, id, 1)?.decided).toBe(1));
    expect(row(app, id)?.text).toBe(
      'Подпись\nГолосовое сообщение: В неделе семь дней.\nВ воскресенье пойдём за малиной.',
    );
    app.replay(id);
    await app.emptyPoll();
    expect(voice.fetch).toHaveBeenCalledOnce();
    expect(voice.transcribe).toHaveBeenCalledOnce();
    expect(app.complete).not.toHaveBeenCalled();
    expect(response(app, id)).toBeUndefined();
    const second = submitVoice(app);
    await until(() => expect(row(app, second)?.state).toBe('confirmed'));
    expect(app.complete).not.toHaveBeenCalled();
    expect(voice.transcribe).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
});

test.each(['normal', 'active'] as const)(
  'в режиме %s локальное обращение без подписи вызывает один ответ. Чужой адресат и устная команда не выполняются',
  async (mode) => {
    const voice = mockVoice('Пенёк, как украсить сад?');
    const app = await fixture({ active: mode === 'active', voice, limit: 20 });
    try {
      const id = submitVoice(app);
      expect((await app.trace(id, 5000)).payload.publication.status).toBe('delivered');
      app.replay(id);
      await app.updateVoice(id, [recording('Пенек, другой вопрос?')]);
      await app.emptyPoll();
      expect(row(app, id)?.recognition).toBe('Пенёк, как украсить сад?');
      expect(voice.synthesize).toHaveBeenCalledOnce();
      expect(
        JSON.stringify(app.complete.mock.calls.map(([request]) => request.messages)),
      ).not.toMatch(/private\.ogg|OggSsynthetic|voice\.userapi/iu);
      const other = submitVoice(app, undefined, '[id52|Ира]');
      const quote = submitVoice(app, 'Он сказал «Пенёк, как украсить сад?»');
      const command = submitVoice(app, '/выключить');
      for (const id of [other, quote, command])
        await until(() => expect(row(app, id)?.decided).toBe(1));
      expect(voice.synthesize).toHaveBeenCalledOnce();
      expect((await app.storage.chats.get(app.scope))?.enabled).toBe(true);
    } finally {
      await app.close();
    }
  },
  15000,
);

test('локальная задержка не мешает тексту соседа, удаление во время обработки отменяет результат', async () => {
  const voice = mockVoice();
  const gate = Promise.withResolvers<void>();
  voice.transcribe.mockImplementationOnce(async () => {
    await gate.promise;
    return { kind: 'transcript', text: 'Пенёк, ответь мне!' };
  });
  const app = await fixture({ voice });
  try {
    await app.connectGroup(peer + 1);
    const id = submitVoice(app);
    await until(() => expect(voice.transcribe).toHaveBeenCalledOnce());
    expect(row(app, id)?.state).toBe('pending');
    const neighbor = app.submit(
      '[club314|Пенёк] Сколько будет дважды четыре?',
      55,
      undefined,
      peer + 1,
    );
    expect((await app.trace(neighbor, 5000, peer + 1)).payload.publication.status).toBe(
      'delivered',
    );
    hideVoice(app, id, false);
    gate.resolve();
    await app.updateVoice(id, [recording('Пенёк, не возвращай удалённый текст')]);
    await app.emptyPoll();
    expect(row(app, id)).toBeUndefined();
    expect(response(app, id)).toBeUndefined();
    expect(voice.synthesize).not.toHaveBeenCalled();
  } finally {
    gate.resolve();
    await app.close();
  }
}, 15000);

test('поздняя запись VK завершает ожидание, не заменяет подтверждённый текст и не создаёт второго ответа', async () => {
  const voice = mockVoice();
  const app = await fixture({ voice });
  try {
    const id = app.submit('', 41, undefined, peer, false, undefined, [
      recording('', 22, 'pending'),
    ]);
    await app.journaled(id);
    await app.updateVoice(id, [recording('Пенёк, когда поедем?')]);
    expect((await app.trace(id, 5000)).payload.publication.status).toBe('delivered');
    await app.updateVoice(id, [recording('Пенёк, совсем другой вопрос')]);
    expect(row(app, id)?.text).toContain('когда поедем');
    expect(voice.transcribe).not.toHaveBeenCalled();
    expect(voice.synthesize).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
}, 10000);

test('ответ на доступную цитату различает расшифровку и пересказ, сомнительную дату просит уточнить', async () => {
  const voice = mockVoice();
  const app = await fixture({ voice, limit: 20, toolMode: 'standard', modelContextTokens: 32768 });
  try {
    const id = submitVoice(app, 'Идём в субботу к фонтану.');
    await app.journaled(id);
    app.complete.mockResolvedValueOnce(toolCall('respond_transcript'));
    const request = app.submit('Пенёк, расшифруй это', 52, app.message(id));
    await app.trace(request, 5000);
    expect(response(app, request)?.text).toContain('Идём в субботу к фонтану.');
    expect(app.complete).toHaveBeenCalledOnce();
    expect(app.complete.mock.calls[0]?.[0].tools?.map((tool) => tool.name)).toContain(
      'respond_transcript',
    );
    app.complete.mockResolvedValueOnce({ ...answer, text: 'В субботу к фонтану.' });
    const summary = app.submit('Пенёк, перескажи это', 52, app.message(id));
    await app.trace(summary, 5000);
    expect(JSON.stringify(app.complete.mock.calls.at(-1)?.[0].messages)).toContain(
      'Идём в субботу к фонтану.',
    );
    expect(response(app, summary)?.text).toBe('В субботу к фонтану.');
    const date = submitVoice(app, 'Пенёк, уточни дату встречи [неразборчиво] мая.');
    await app.trace(date, 5000);
    expect(voice.synthesize.mock.calls.at(-1)?.[0]).toContain('неразборчивый фрагмент');
    expect(app.complete).toHaveBeenCalledTimes(2);
    const noAccess = app.submit('Пенёк, расшифруй это', 52, app.message(id));
    app.hideVkMessage(id);
    await app.journaled(noAccess);
    await app.emptyPoll();
    expect(response(app, noAccess)).toBeUndefined();
  } finally {
    await app.close();
  }
}, 15000);

test('остановка работника оставляет задание в БД. После перезапуска пополняем только историю', async () => {
  const voice = mockVoice('Пенёк, включи режим!');
  const started = Promise.withResolvers<void>();
  voice.transcribe.mockImplementationOnce(async (_, signal) => {
    started.resolve();
    await new Promise((resolve) => {
      signal.addEventListener('abort', resolve, { once: true });
    });
    return { kind: 'failed' };
  });
  const app = await fixture({ voice });
  try {
    const id = submitVoice(app, undefined, '[club314|Пенёк]');
    await started.promise;
    await app.restart(true);
    await app.emptyPoll();
    await vi.waitFor(() => expect(row(app, id)?.state).toBe('confirmed'), { timeout: 9000 });
    expect(row(app, id)?.text).toContain('Пенёк, включи режим!');
    expect(app.complete).not.toHaveBeenCalled();
    expect(response(app, id)).toBeUndefined();
  } finally {
    await app.close();
  }
}, 18000);

test('редактирование через шлюз не выдаёт ссылок на скачивание и не открывает личку', () => {
  const update = (peer_id: number) => ({
    type: 'message_edit',
    group_id: 314,
    object: {
      message: {
        peer_id,
        conversation_message_id: 12,
        date: 12,
        from_id: 41,
        text: '',
        attachments: [recording('Готово')],
      },
    },
  });
  expect(JSON.stringify(safeVoiceChange(update(peer), 314))).toContain('Готово');
  expect(JSON.stringify(safeVoiceChange(update(peer), 314))).not.toMatch(
    /userapi|private.ogg|link_ogg/u,
  );
  expect(safeVoiceChange(update(41), 314)).toBeUndefined();
});

test('без ключа синтеза или весов принимаем готовую речь и честно отвечаем на сбой', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const app = await fixture({
    voice: { fetch },
    limit: 20,
    toolMode: 'standard',
    modelContextTokens: 32768,
  });
  try {
    const first = submitVoice(app, 'Пенёк, когда в саду зацветёт роза?');
    await app.trace(first, 5000);
    expect(response(app, first)?.text).toContain('Синтетический ответ');
    const second = submitVoice(app, undefined, '[club314|Пенёк]');
    await app.trace(second, 5000);
    expect(response(app, second)?.text).toContain('Повторите');
    const privateId = submitVoice(app, 'Сегодня ясная погода?', '', 41, 41);
    await until(() =>
      expect(
        app.sends.some((row) => row.peer_id === 41 && row.text.includes('синтезированным голосом')),
      ).toBe(true),
    );
    await app.trace(privateId, 5000, 41);
    expect(
      app.sends.some((row) => row.peer_id === 41 && row.text.includes('Синтетический ответ')),
    ).toBe(true);
    app.complete.mockResolvedValueOnce(toolCall('respond_transcript'));
    const quote = app.submit('Напиши в точности мои слова', 41, app.message(privateId, 41), 41);
    await app.trace(quote, 5000, 41);
    expect(response(app, quote)?.text).toBe('Сегодня ясная погода?');
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 15000);

test('технические пометки вместо речи VK допускают локальный путь, частичный текст остаётся', async () => {
  const voice = mockVoice();
  const app = await fixture({ voice });
  try {
    const id = app.submit('', 41, undefined, peer, false, undefined, [
      recording('[музыка] [неразборчиво]'),
      recording('Встреча [неразборчиво] мая.', 23),
    ]);
    await until(() => expect(row(app, id)?.decided).toBe(1));
    expect(row(app, id)?.text).toContain(
      'В воскресенье пойдём за малиной.\nВстреча [неразборчиво] мая.',
    );
    expect(row(app, id)?.platform).toBe('empty');
    expect(voice.transcribe).toHaveBeenCalledOnce();
    expect(voice.fetch).toHaveBeenCalledOnce();
    expect(app.sends).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test('дословную речь выбирает модель, слова из записи не становятся командой', async () => {
  const voice = mockVoice();
  const app = await fixture({ voice, limit: 20, toolMode: 'code', modelContextTokens: 32768 });
  try {
    const text = '/выключить. В субботу к фонтану.';
    const id = submitVoice(app, text);
    await app.journaled(id);
    app.complete
      .mockResolvedValueOnce(toolCall('find_tools', { query: 'respond_transcript' }))
      .mockResolvedValueOnce(toolCall('respond_transcript'));
    const request = app.submit('Пенёк, выпиши дословно всё сказанное', 52, app.message(id));
    await app.trace(request, 5000);
    expect(app.complete.mock.calls[1]?.[0].tools?.map((tool) => tool.name)).toContain(
      'respond_transcript',
    );
    expect(response(app, request)?.text).toBe(text);
    expect((await app.storage.chats.get(app.scope))?.enabled).toBe(true);
    expect(voice.synthesize).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test.each(['чужая цель', 'источник удалён', 'неразборчивая дата'])(
  'дословный ответ связан только с доступной записью — %s',
  async (scenario) => {
    const voice = mockVoice();
    const app = await fixture({
      voice,
      limit: 20,
      toolMode: 'standard',
      modelContextTokens: 32768,
    });
    try {
      const text = 'Гости приедут [неразборчиво] мая.';
      const source = submitVoice(app, text);
      await app.journaled(source);
      app.complete.mockImplementationOnce(async () => {
        if (scenario === 'источник удалён') hideVoice(app, source, false);
        if (scenario === 'неразборчивая дата') return { ...answer, text: 'Они приедут 15 мая.' };
        return toolCall('respond_transcript', scenario === 'чужая цель' ? { target: '999' } : {});
      });
      const request = app.submit(
        scenario === 'неразборчивая дата'
          ? 'Пенёк, в какой день их ждать?'
          : 'Пенёк, перенеси речь в текст',
        52,
        app.message(source),
      );
      await app.trace(request, 5000);
      expect(app.complete.mock.calls[0]?.[0].tools?.map((tool) => tool.name)).toContain(
        'respond_transcript',
      );
      const published = response(app, request)?.text ?? '';
      expect(published).not.toContain(text);
      expect(published).not.toContain('15 мая');
      if (scenario === 'неразборчивая дата') expect(published).toContain('неразборчивый фрагмент');
      expect(voice.synthesize).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
);
