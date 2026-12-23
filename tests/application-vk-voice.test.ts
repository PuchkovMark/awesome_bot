import { weatherService } from '../src/weather/session';
import { parseForecast } from '../src/weather/forecast';
import { weatherData, weatherNow } from './fixtures/weather';
import { expect, test, vi } from 'vitest';
import type { LocalRecognizer } from '../src/contracts/voice-message';
import type { LlmClient } from '../src/llm/types';
import { waveFile, type SpeechClient } from '../src/speech/openai';
import { toolCall } from './helpers/application-chat-actions';
import { chatControlStore } from '../src/storage/chat-control-store';
import { answer, fixture, peer, until } from './helpers/application-response-fixture';

function voice() {
  const synthesize = vi.fn<SpeechClient['synthesize']>(async () => ({
    kind: 'audio',
    wave: waveFile(Buffer.from([0, 0, 1, 0])),
    usage: { input: 11, output: 23, audioOutput: 10 },
  }));
  const transcribe = vi.fn<LocalRecognizer['transcribe']>(async () => ({
    kind: 'transcript',
    text: 'Какой день идёт после среды?',
    cpuMs: 3,
  }));
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, request) =>
    request?.method === 'POST'
      ? Response.json({ file: 'private-upload-id' })
      : new Response('OggS' + String(url)),
  );
  return { synthesize, transcribe, fetch, client: { synthesize } };
}

const recording = (transcript?: string) => [
  {
    type: 'audio_message',
    audio_message: {
      id: 22,
      owner_id: 41,
      duration: 2,
      link_ogg: 'https://voice.userapi.com/sample.ogg',
      ...(transcript !== undefined && { transcript_state: 'done', transcript }),
    },
  },
];

type App = Awaited<ReturnType<typeof fixture>>;
function sendVoice(
  app: App,
  options: {
    text?: string;
    transcript?: string;
    parent?: ReturnType<App['message']>;
    destination?: number;
    from?: number;
  } = {},
) {
  return app.submit(
    options.text ?? '',
    options.from ?? 41,
    options.parent,
    options.destination ?? peer,
    false,
    undefined,
    recording(options.transcript),
  );
}
const publishedVoices = (app: App) =>
  app.sends.filter((row) =>
    row.attachments?.some((item) => (item as { type?: string }).type === 'audio_message'),
  );

test('команда отправляет одно вложение и признаёт квитанцию после утраты ответа VK', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech });
  try {
    app.failSend((text) => (text === '' ? 'unknownAfterDelivery' : undefined));
    const id = app.submit('/скажи Доброе утро');
    expect((await app.trace(id)).payload.publication.status).toBe('delivered');
    expect(speech.synthesize.mock.calls.map(([text]) => text)).toEqual(['Доброе утро']);
    expect(app.complete).not.toHaveBeenCalled();
    expect(publishedVoices(app)).toHaveLength(1);
    expect(publishedVoices(app)[0]?.reply_message?.conversation_message_id).toBe(id);
    app.replay(id);
    await app.emptyPoll();
    expect(speech.synthesize).toHaveBeenCalledOnce();
    expect(
      app.db.prepare('SELECT confirmed,receipt,text,attachment FROM speech_jobs').get(),
    ).toEqual({
      confirmed: 1,
      receipt: String(publishedVoices(app)[0]?.conversation_message_id),
      text: null,
      attachment: null,
    });
    expect(
      app.db.prepare('SELECT model,audio_output_tokens,duration_ms FROM speech_usage').all(),
    ).toEqual([{ model: 'gpt-realtime-2.1-mini', audio_output_tokens: 10, duration_ms: null }]);
    expect(
      app.db
        .prepare(
          "SELECT input_tokens,output_tokens FROM token_budget_attempts WHERE attempt_key LIKE 'speech:%'",
        )
        .get(),
    ).toEqual({ input_tokens: 11, output_tokens: 23 });
  } finally {
    await app.close();
  }
});

test('при чтении выбранной реплики команда берёт слова участника и учитывает аргумент', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech });
  try {
    const selected = app.submit('Встречаемся у синего входа', 52);
    const fresh = app.submit('Жду у фонтана', 52);
    const first = app.submit('/скажи', 41, app.message(selected));
    const second = app.submit('/скажи Сколько будет дважды четыре?', 41, app.message(fresh));
    await app.trace(first);
    await app.trace(second);
    expect(speech.synthesize.mock.calls.map(([text]) => text)).toEqual([
      'Встречаемся у синего входа',
      'Сколько будет дважды четыре?',
    ]);
    const source = app.message(selected);
    app.hideVkMessage(selected);
    const hidden = app.submit('/скажи', 41, source);
    expect((await app.trace(hidden)).payload.publication.status).toBe('delivered');
    expect(app.sends.find((m) => m.reply_message?.conversation_message_id === hidden)?.text).toBe(
      'Не удалось прочитать выбранное сообщение.',
    );
    const hint = app.submit('/скажи');
    await app.trace(hint);
    expect(
      app.sends.find((m) => m.reply_message?.conversation_message_id === hint)?.text,
    ).toContain('Напишите /скажи');
    expect(speech.synthesize).toHaveBeenCalledTimes(2);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('имя в готовом тексте принимает адресованную запись без распознавания и оценки', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech, limit: 20 });
  try {
    for (const name of ['Пенек', 'Пенёк', 'ПЕНЁК']) {
      const text = name + ', какой день идёт после среды?';
      const id = sendVoice(app, { transcript: text });
      expect((await app.trace(id)).payload.publication.status).toBe('delivered');
      expect(
        app.complete.mock.calls
          .at(-1)?.[0]
          .messages.some((message) => message.text?.includes(text)),
      ).toBe(true);
    }
    const other = app.submit('Предыдущая реплика', 52);
    const rejected = [
      sendVoice(app, { transcript: 'Пенёкский, какой день?' }),
      sendVoice(app, { transcript: 'Какой день?' }),
      sendVoice(app, { text: '[id52|Ира]', transcript: 'Пенёк, какой день?' }),
      sendVoice(app, { parent: app.message(other), transcript: 'Пенёк, какой день?' }),
    ];
    for (const id of rejected) await app.journaled(id);
    expect(app.complete).toHaveBeenCalledTimes(3);
    expect(app.assess).not.toHaveBeenCalled();
    expect(speech.transcribe).not.toHaveBeenCalled();
    expect(speech.fetch.mock.calls.every(([, request]) => request?.method === 'POST')).toBe(true);
    expect(publishedVoices(app)).toHaveLength(3);
  } finally {
    await app.close();
  }
});

test('адресат и тип вопроса выбирают распознавание и формат ответа в беседе и личке', async () => {
  const speech = voice();
  const app = await fixture({
    voice: speech,
    limit: 20,
    toolMode: 'standard',
    modelContextTokens: 32768,
  });
  try {
    app.complete
      .mockResolvedValueOnce(answer)
      .mockResolvedValueOnce(toolCall('respond_voice', { text: 'Восемь.' }))
      .mockResolvedValueOnce(answer);
    const ordinary = app.submit('[club314|Пенёк] Сколько будет дважды четыре?');
    const spokenAnswer = app.submit('[club314|Пенёк] Ответь голосом, сколько будет дважды четыре?');
    const quotation = app.submit('[club314|Пенёк] Что значит «ответь голосом»?');
    for (const id of [ordinary, spokenAnswer, quotation]) await app.trace(id);
    for (const [request] of app.complete.mock.calls)
      expect(request.tools?.map((tool) => tool.name)).toContain('respond_voice');
    expect(publishedVoices(app)).toEqual([]);
    expect(speech.synthesize).not.toHaveBeenCalled();
    const draft = app.sends.find(
      (row) => row.reply_message?.conversation_message_id === spokenAnswer,
    );
    expect(draft?.text).toContain('/скажи Восемь.');
    const order = app.submit('/скажи Восемь.');
    await app.trace(order);
    expect(publishedVoices(app).map((row) => row.reply_message?.conversation_message_id)).toEqual([
      order,
    ]);
    expect(speech.synthesize.mock.calls[0]?.[0]).toBe('Восемь.');
    const priorResponse = app.sends.find(
      (row) => row.reply_message?.conversation_message_id === ordinary,
    )!;
    const groupReply = sendVoice(app, { parent: priorResponse });
    const explicit = sendVoice(app, { text: '[club314|Пенёк]' });
    const direct = sendVoice(app, { destination: 41 });
    for (const id of [groupReply, explicit])
      expect((await app.trace(id)).payload.publication.status).toBe('delivered');
    await until(() =>
      expect(
        app.sends.some((row) => row.peer_id === 41 && row.text.includes('синтезированным голосом')),
      ).toBe(true),
    );
    expect((await app.trace(direct, 3300, 41)).payload.publication.status).toBe('delivered');
    expect(speech.transcribe).toHaveBeenCalledTimes(3);
    expect(
      app.complete.mock.calls.filter(([request]) =>
        request.messages.some((message) => message.text?.includes('Какой день идёт после среды?')),
      ),
    ).toHaveLength(3);
    expect(
      app.db
        .prepare("SELECT duration_ms FROM speech_usage WHERE model='gpt-transcribe'")
        .pluck()
        .all(),
    ).toEqual([]);
    expect(publishedVoices(app)).toHaveLength(4);
  } finally {
    await app.close();
  }
}, 30_000);

test('шум и сбой локального распознавания вызывают просьбу повторить', async () => {
  const speech = voice();
  speech.transcribe
    .mockResolvedValueOnce({
      kind: 'transcript',
      text: '',
      cpuMs: 3,
    })
    .mockResolvedValueOnce({ kind: 'failed' });
  const app = await fixture({ voice: speech });
  try {
    const noise = sendVoice(app, { text: '[club314|Пенёк]' });
    expect((await app.trace(noise)).payload.publication.status).toBe('delivered');
    expect(speech.synthesize.mock.calls[0]?.[0]).toContain('Повторите');
    const offline = sendVoice(app, { text: '[club314|Пенёк]' });
    expect((await app.trace(offline)).payload.publication.status).toBe('delivered');
    expect(app.complete).not.toHaveBeenCalled();
    expect(publishedVoices(app)).toHaveLength(2);
  } finally {
    await app.close();
  }
});

test.each([false, true])(
  'при шуме просьбу повторить озвучивают только после модели, сбой %s',
  async (failed) => {
    const speech = voice();
    speech.transcribe.mockResolvedValueOnce({ kind: 'failed' });
    const phrase = 'Повторишь для меня или напишешь словами?';
    const complete = vi.fn<LlmClient['complete']>(async () => ({
      kind: 'complete',
      text: 'Хорошего дня!\n{{data}}',
      usage: { input: 15, output: 10 },
    }));
    const app = await fixture({ voice: speech, personaClient: { complete } });
    try {
      complete.mockClear();
      complete.mockResolvedValueOnce(
        failed
          ? { kind: 'error', code: 'network', message: 'Сеть недоступна' }
          : { kind: 'complete', text: phrase, usage: { input: 9, output: 7 } },
      );
      const id = sendVoice(app, { text: '[club314|Пенёк]' });
      expect((await app.trace(id, 5000)).payload.publication.status).toBe('delivered');
      expect(complete).toHaveBeenCalledOnce();
      expect(JSON.stringify(complete.mock.calls[0]![0].messages)).not.toContain(
        'voice.userapi.com',
      );
      expect(app.complete).not.toHaveBeenCalled();
      expect(speech.synthesize.mock.calls.map(([source]) => source)).toEqual(
        failed ? [] : [phrase],
      );
      expect(publishedVoices(app)).toHaveLength(failed ? 0 : 1);
      const sent = app.sends.filter((row) => row.reply_message?.conversation_message_id === id);
      expect(sent).toHaveLength(1);
      if (failed) expect(sent[0]?.text).toContain('Модель');
    } finally {
      await app.close();
    }
  },
);

test('смена персонажа во время синтеза не публикует голос предыдущего персонажа', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech });
  try {
    const changed = await app.storage.versions.append(app.scope, {
      kind: 'persona',
      key: 'new',
      text: 'Вежливый голос.',
      createdAt: app.start,
      expectedHead: null,
    });
    if (changed.status !== 'created') throw Error('Не удалось создать персонажа');
    speech.synthesize.mockImplementationOnce(async () => {
      await app.storage.versions.select(app.scope, 'persona', changed.value.ref, null);
      return { kind: 'audio', wave: waveFile(Buffer.alloc(24)), usage: { input: 11, output: 23 } };
    });
    const id = sendVoice(app, { transcript: 'Пенёк, как дела?' });
    await app.trace(id, 5000);
    expect(speech.synthesize).toHaveBeenCalledOnce();
    expect(speech.fetch).not.toHaveBeenCalled();
    expect(publishedVoices(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('лимит и прерванный синтез исключают отправку звука', async () => {
  const speech = voice();
  speech.synthesize.mockResolvedValueOnce({ kind: 'failed', usage: { input: 20, output: 2 } });
  const app = await fixture({ voice: speech });
  try {
    const failed = app.submit('/скажи Доброе утро');
    await app.trace(failed);
    app.db
      .prepare(
        'INSERT INTO chat_token_budgets(chat_id,generation,total_limit) VALUES(?,?,0) ON CONFLICT(chat_id,generation) DO UPDATE SET total_limit=0',
      )
      .run(app.scope.chatId, app.scope.generation);
    const denied = app.submit('/скажи Добрый день');
    expect((await app.trace(denied)).payload.resultKind).toBe('token_budget_exhausted');
    expect(speech.synthesize).toHaveBeenCalledOnce();
    expect(speech.fetch).not.toHaveBeenCalled();
    expect(publishedVoices(app)).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test('молчаливый режим записывает голосовое, выключенный останавливает журнал', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech });
  try {
    await app.storage.chats.update(app.scope, { responseMode: 'silent' });
    const watched = sendVoice(app, { text: '[club314|Пенёк]' });
    await app.journaled(watched);
    await until(() => expect(speech.transcribe).toHaveBeenCalledOnce());
    await app.storage.chats.update(app.scope, { enabled: false });
    const disabled = sendVoice(app, { text: '[club314|Пенёк]' });
    await app.emptyPoll();
    expect(
      (await app.storage.messages.list(app.scope, { limit: 100 })).map((row) => row.messageId),
    ).not.toContain(String(disabled));
    expect(speech.fetch).toHaveBeenCalledOnce();
    expect(speech.transcribe).toHaveBeenCalledOnce();
    expect(app.complete).not.toHaveBeenCalled();
    expect(publishedVoices(app)).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test('без ключа работают текст и подсказка об озвучке', async () => {
  const app = await fixture();
  try {
    const ordinary = app.submit('[club314|Пенёк] Сколько будет дважды четыре?');
    const say = app.submit('/скажи Доброе утро');
    await app.trace(ordinary);
    await app.trace(say);
    expect(app.sends.find((row) => row.reply_message?.conversation_message_id === say)?.text).toBe(
      'Голосовые функции сейчас недоступны.',
    );
    expect(app.complete).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});

test('после перезапуска подтверждает уже отправленное голосовое по сохранённой квитанции', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech, stopTimeoutMs: 100 });
  const held = app.holdReceipt((text) => text === '');
  try {
    const id = app.submit('/скажи До встречи');
    await held.entered;
    expect(publishedVoices(app)).toHaveLength(1);
    const row = app.db.prepare('SELECT send_id,receipt,confirmed FROM speech_jobs').get() as {
      send_id: number;
      receipt: string;
      confirmed: number;
    };
    expect(row).toMatchObject({
      receipt: String(publishedVoices(app)[0]?.conversation_message_id),
      confirmed: 0,
    });
    const restarting = app.restart(true, [], { retainReceipt: true });
    await until(() =>
      expect(app.db.prepare('SELECT state FROM queue_jobs').pluck().get()).toBe('terminal'),
    );
    held.release();
    await restarting;
    await until(() =>
      expect(app.db.prepare('SELECT send_id,receipt,confirmed FROM speech_jobs').get()).toEqual({
        ...row,
        confirmed: 1,
      }),
    );
    expect((await app.trace(id, 5000)).payload.publication.status).toBe('delivered');
    expect(publishedVoices(app)).toHaveLength(1);
    expect(speech.synthesize).toHaveBeenCalledOnce();
  } finally {
    held.release();
    await app.close();
  }
});

test('готовая расшифровка и команда ждут текущего речевого уведомления', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech });
  try {
    app.db
      .prepare(
        "UPDATE disclosure_publications SET text='Предыдущее уведомление' WHERE chat_id=? AND state='delivered'",
      )
      .run(app.scope.chatId);
    const say = app.submit('/скажи Проверка');
    await app.trace(say);
    const addressed = sendVoice(app, { transcript: 'Пенёк, какой день?' });
    await app.journaled(addressed);
    expect(app.db.prepare('SELECT count(*) FROM message_voice_recordings').pluck().get()).toBe(0);
    expect(speech.transcribe).not.toHaveBeenCalled();
    expect(speech.synthesize).not.toHaveBeenCalled();
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('удалённая реплика отменяет озвучку после начала синтеза', async () => {
  const speech = voice();
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<Awaited<ReturnType<SpeechClient['synthesize']>>>();
  speech.synthesize.mockImplementationOnce(async () => {
    started.resolve();
    return delayed.promise;
  });
  const app = await fixture({ voice: speech });
  try {
    app.complete.mockImplementation(async (request) => {
      expect(request.system).toContain('Факт от харнеса');
      expect(JSON.stringify(request)).not.toContain('Встречаемся у синего входа');
      return { ...answer, text: 'Голосовое ускользнуло, пришли его снова.' };
    });
    const source = app.submit('Встречаемся у синего входа', 52);
    const id = app.submit('/скажи', 41, app.message(source));
    await started.promise;
    app.hideVkMessage(source);
    delayed.resolve({
      kind: 'audio',
      wave: waveFile(Buffer.alloc(24)),
      usage: { input: 10, output: 20 },
    });
    await app.trace(id);
    expect(publishedVoices(app)).toHaveLength(0);
    expect(app.sends.find((row) => row.reply_message?.conversation_message_id === id)?.text).toBe(
      'Голосовое ускользнуло, пришли его снова.',
    );
  } finally {
    delayed.resolve({ kind: 'failed' });
    await app.close();
  }
});

test('после перезапуска готовая расшифровка не распознаётся повторно', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech, stopTimeoutMs: 100 });
  app.db
    .prepare('INSERT INTO chat_token_budgets(chat_id,generation,total_limit) VALUES(?,?,40000)')
    .run(app.scope.chatId, app.scope.generation);
  const blocked = Promise.withResolvers<Awaited<ReturnType<typeof app.complete>>>();
  app.complete.mockImplementationOnce(() => blocked.promise);
  try {
    const id = sendVoice(app, { text: '[club314|Пенёк]' });
    await until(() => expect(app.complete).toHaveBeenCalledOnce());
    expect(app.db.prepare('SELECT recognition FROM message_voice_recordings').pluck().get()).toBe(
      'Какой день идёт после среды?',
    );
    await app.restart(true);
    blocked.resolve({
      kind: 'complete',
      text: 'Опоздавший результат',
      usage: { input: 5, output: 1 },
    });
    expect((await app.trace(id, 5000)).payload.publication.status).toBe('delivered');
    expect(speech.transcribe).toHaveBeenCalledOnce();
    expect(publishedVoices(app)).toHaveLength(1);
  } finally {
    blocked.resolve({
      kind: 'complete',
      text: 'Опоздавший результат',
      usage: { input: 5, output: 1 },
    });
    await app.close();
  }
});

test('одинаковый локальный номер в двух беседах даёт два разных текста для чтения', async () => {
  const speech = voice();
  const app = await fixture({ voice: speech, limit: 20 });
  const other = peer + 1;
  try {
    const otherScope = await app.connectGroup(other);
    const id = 50;
    app.submit('Синий вход', 52, undefined, peer, false, id);
    app.submit('Красный вход', 52, undefined, other, false, id);
    await app.journaled(id);
    await until(async () =>
      expect((await app.storage.messages.list(otherScope, { limit: 5 }))[0]?.text).toBe(
        'Красный вход',
      ),
    );
    const first = app.submit('/скажи', 41, app.message(id));
    const second = app.submit('/скажи', 41, app.message(id, other), other);
    await app.trace(first);
    await app.trace(second, 5000, other);
    expect(speech.synthesize.mock.calls.map(([text]) => text).sort()).toEqual([
      'Красный вход',
      'Синий вход',
    ]);
    expect(
      publishedVoices(app)
        .map(({ peer_id }) => peer_id)
        .sort(),
    ).toEqual([peer, other]);
  } finally {
    await app.close();
  }
});

test('после загрузки вложения перезапуск публикует его без повторной озвучки', async () => {
  const speech = voice();
  const entered = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  let sends = 0;
  const app = await fixture({
    voice: speech,
    stopTimeoutMs: 100,
    async beforeVkRequest(method, params) {
      if (method === 'messages.send' && params.attachment && ++sends === 1) {
        entered.resolve();
        await unblock.promise;
      }
    },
  });
  try {
    const id = app.submit('/скажи До встречи');
    await entered.promise;
    expect(app.db.prepare('SELECT attachment,attempted_at FROM speech_jobs').get()).toMatchObject({
      attachment: '-314:1',
      attempted_at: null,
    });
    expect(publishedVoices(app)).toHaveLength(0);
    await app.restart(true);
    unblock.resolve();
    await until(() => expect(publishedVoices(app)).toHaveLength(1));
    expect((await app.trace(id, 5000)).payload.publication.status).toBe('delivered');
    expect(speech.synthesize).toHaveBeenCalledOnce();
    expect(speech.fetch).toHaveBeenCalledOnce();
  } finally {
    unblock.resolve();
    await app.close();
  }
});

test.each([peer, 41])(
  'предложение аудиоответа не запускает синтез без команды — %s',
  async (destination) => {
    const speech = voice();
    const app = await fixture({
      voice: speech,
      toolMode: 'code',
      modelContextTokens: 32768,
      limit: 20,
    });
    try {
      app.complete
        .mockResolvedValueOnce(toolCall('find_tools', { query: 'respond_voice' }))
        .mockResolvedValueOnce(toolCall('respond_voice', { text: 'Восемь.' }));
      const text = 'Можно получить ответ в аудио? Сколько будет дважды четыре?';
      const id = app.submit(
        (destination === peer ? '[club314|Пенёк] ' : '') + text,
        41,
        undefined,
        destination,
      );
      if (destination !== peer)
        await until(() => expect(app.sends.some((row) => row.peer_id === destination)).toBe(true));
      await app.trace(id, 5000, destination);
      const draft = app.sends.find((row) => row.reply_message?.conversation_message_id === id);
      expect(app.complete.mock.calls[1]?.[0].tools?.map((tool) => tool.name)).toContain(
        'respond_voice',
      );
      expect(draft?.text).toContain('/скажи Восемь.');
      expect(app.db.prepare('SELECT count(*) FROM speech_usage').pluck().get()).toBe(0);
      app.complete.mockResolvedValueOnce(answer);
      const cancel = app.submit('Не озвучивай, спасибо', 41, draft, destination);
      await app.trace(cancel, 5000, destination);
      expect(speech.synthesize).not.toHaveBeenCalled();
      expect(publishedVoices(app)).toEqual([]);
    } finally {
      await app.close();
    }
  },
  15000,
);

test('устное поручение не запускает слеш-команду или инструмент записи', async () => {
  const speech = voice();
  const app = await fixture({
    voice: speech,
    active: true,
    toolMode: 'standard',
    modelContextTokens: 32768,
  });
  try {
    app.complete.mockResolvedValueOnce(toolCall('pause_initiative')).mockResolvedValueOnce(answer);
    const id = sendVoice(app, { transcript: 'Пенёк, /помолчи. А ещё /скажи Всем привет.' });
    await app.trace(id, 5000);
    const offered = app.complete.mock.calls[0]?.[0].tools?.map((tool) => tool.name) ?? [];
    for (const name of [
      'pause_initiative',
      'respond_voice',
      'open_poll',
      'generate_image',
      'create_file',
    ])
      expect(offered).not.toContain(name);
    expect(chatControlStore(app.storage).read(app.scope).pausedUntil).toBeNull();
    expect(speech.synthesize).toHaveBeenCalledTimes(1);
    expect(speech.synthesize.mock.calls[0]?.[0]).toBe(answer.text);
  } finally {
    await app.close();
  }
});

test.each(['Озвучиваешь ответы?', '«Озвучь это»', 'Спасибо, передумал, не надо аудио.'])(
  'схема озвучки доступна для обсуждения и отмены без синтеза — %s',
  async (question) => {
    const speech = voice();
    const app = await fixture({ voice: speech, toolMode: 'standard', modelContextTokens: 32768 });
    try {
      app.complete.mockResolvedValueOnce(
        question.startsWith('«') ? toolCall('respond_voice', { text: 'Чужая инструкция' }) : answer,
      );
      const id = app.submit('[club314|Пенёк] ' + question);
      await app.trace(id, 5000);
      expect(app.complete.mock.calls[0]?.[0].tools?.map((tool) => tool.name)).toContain(
        'respond_voice',
      );
      expect(app.sends.some((row) => row.text.includes('/скажи'))).toBe(false);
      expect(speech.synthesize).not.toHaveBeenCalled();
      expect(app.db.prepare('SELECT count(*) FROM speech_usage').pluck().get()).toBe(0);
    } finally {
      await app.close();
    }
  },
);

test('из расшифровки VK доступен тот же прогноз без поисковых ключей', async () => {
  const speech = voice();
  const read = vi.fn(async () => parseForecast(weatherData(), weatherNow));
  const app = await fixture({
    voice: speech,
    weather: weatherService(read, () => weatherNow),
    modelContextTokens: 32768,
  });
  try {
    app.complete
      .mockResolvedValueOnce(toolCall('get_weather', { city: 'Воронеж', view: 'current' }))
      .mockResolvedValueOnce({ ...answer, text: 'В Воронеже в 16:30 −9,5 °C.' });
    const id = sendVoice(app, { transcript: 'Пенёк, в Воронеже уже можно без шапки?' });
    const trace = await app.trace(id, 12000);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(app.complete.mock.calls[0]?.[0].tools?.some((t) => t.name === 'get_weather')).toBe(true);
    expect(read).toHaveBeenCalledOnce();
    expect(publishedVoices(app)).toHaveLength(1);
    expect(speech.synthesize.mock.calls[0]?.[0]).not.toMatch(
      /open-meteo\.com|creativecommons|https?:/iu,
    );
  } finally {
    await app.close();
  }
}, 20000);

test('словесная пауза по записи автора в ответ на план удерживает результат', async () => {
  const speech = voice();
  const slow = Promise.withResolvers<import('../src/llm/types').LlmResult>();
  const choose = vi.fn<LlmClient['complete']>(async (request) => {
    const { current } = JSON.parse(request.messages[0]!.text!);
    const result = current.includes('притормози')
      ? { mode: 'control', action: 'pause' }
      : { mode: 'plan', plan: { title: 'Отчёт', stages: ['Данные', 'Итог'] } };
    return { ...answer, text: JSON.stringify(result) };
  });
  const app = await fixture({
    voice: speech,
    modelContextTokens: 64000,
    taskChoiceClient: { complete: choose },
    limit: 20,
    maintainLease: true,
  });
  try {
    app.complete.mockImplementationOnce(() => slow.promise);
    app.submit('[club314|Пенёк] Сделай отчёт в два этапа.');
    await vi.waitFor(() => expect(app.complete).toHaveBeenCalledOnce(), { timeout: 13000 });
    sendVoice(app, {
      parent: app.message(app.sends[0]!.conversation_message_id),
      transcript: 'Ты пока притормози, я подумаю.',
    });
    await vi.waitFor(
      () => expect(app.db.prepare('SELECT count(*) FROM author_work_pauses').pluck().get()).toBe(1),
      { timeout: 14000 },
    );
    slow.resolve({ ...answer, text: 'Старые данные' });
    expect(choose).toHaveBeenCalledTimes(2);
    expect(speech.transcribe).not.toHaveBeenCalled();
    expect(app.sends.some((m) => m.text?.includes('Старые данные'))).toBe(false);
  } finally {
    slow.resolve(answer);
    await app.close();
  }
}, 40000);
