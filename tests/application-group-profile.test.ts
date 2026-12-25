import { expect, test } from 'vitest';
import { answer, fixture, mention, peer, until } from './helpers/application-response-fixture';
import { photoAttachment } from './helpers/vk-photos';
import type { LlmToolCall } from '../src/llm/types';
import { submittedFields } from '../src/core/questionnaire/submitted-form';
import {
  legacyQuestionnaire,
  questionnaireQuestions,
} from '../src/core/questionnaires/legacy-template';
import { submittedQuestionnaireHint } from '../src/core/questionnaire/text';
import { personalDataStore } from '../src/storage/personal-data-store';

function call(name: string, id: string, args: object) {
  const operation: LlmToolCall = { name, id, arguments: JSON.stringify(args) };
  return {
    kind: 'tool_calls' as const,
    calls: [operation],
    text: null,
    usage: { input: 15, output: 5 },
  };
}

test('при разборе полей учитываются данные автора и границы цитат', () => {
  const text = [
    'Учти для профиля: это не поле',
    'Имя: Ольга',
    '«Анкета другого участника',
    'Город: Иркутск',
    '»',
    '„Пришлю пример',
    'Работа: переводчик',
    '“',
    '> Работа: архитектор',
    'Город (только боту): Казань',
    'Запиши интересный факт: беру уроки',
    'Хобби: сохранять марки',
    'https://example.com/',
  ].join('\n');
  const custom = { field: 'Запиши интересный факт', value: 'беру уроки' };
  const form = submittedFields(text, [], [custom, { field: 'Работа', value: 'архитектор' }]);
  expect(form.fields).toEqual([
    { field: 'name', value: 'Ольга' },
    { field: 'city', value: 'Казань', private: true },
    { field: 'запиши интересный факт', value: custom.value },
    { field: 'interest', value: 'сохранять марки' },
  ]);
  expect(submittedFields('Хобби: мо«чужое»ре', [], []).fields).toEqual([]);
  expect(submittedFields('Анкета Маши «из поездки»\nИмя: Маша', [], []).fields).toEqual([]);
  expect(submittedFields('сохрани анкету: ничего', [], []).fields).toEqual([]);
});

test('пустой список, неподходящий номер и цитаты не дают значений из вопросов', () => {
  const { questions } = legacyQuestionnaire;
  const blank = questions.map(({ text, position }) => String(position) + '. ' + text).join('\n');
  expect(submittedFields(blank, questions, [])).toEqual({ fields: [], skipped: 16 });
  const invalid = [
    '1. Кофе или чай?\nОтвет: чужой номер',
    '1. Вопрос старой редакции?\nОтвет: неизвестно',
    '1. Сколько лет?\n> Ответ: 31\nОтвет: 32',
    '1. Сколько лет?\nОтвет: «31»',
    '1. Сколько лет?\nОтвет: Кофе или чай?',
    '1. Сколько лет?\nОтвет: —',
    '1. Сколько лет?\nОтвет: ' + 'а'.repeat(601),
  ];
  for (const text of invalid) expect(submittedFields(text, questions, []).fields, text).toEqual([]);
});

test('разбор учитывает текст редакции, явные пропуски и видимость обеих строк', () => {
  const questions = questionnaireQuestions([
    'Возраст?',
    'Как звать?',
    'Куда: на юг или на север?',
    'Город?',
    'Как отдыхаешь?',
    'Любимый цвет?',
  ]);
  const text = [
    '1) Возраст? (только боту)',
    '',
    'Ответ: 28',
    '2. Как звать?',
    'Ответ:',
    'Куда: на юг или на север? — Ответ: на юг',
    '4. Город?',
    'Ответ: Тула (только боту)',
    '5. Как отдыхаешь?',
    'Катаюсь на лыжах',
    '6. Ответ: синий',
  ].join('\r\n');
  expect(submittedFields(text, questions, [])).toEqual({
    fields: [
      { field: 'возраст?', value: '28', private: true },
      { field: 'куда: на юг или на север?', value: 'на юг' },
      { field: 'город?', value: 'Тула', private: true },
      { field: 'как отдыхаешь?', value: 'Катаюсь на лыжах' },
      { field: 'любимый цвет?', value: 'синий' },
    ],
    skipped: 1,
  });
});

const save = 'Пенёк, сохрани эту анкету';
const groupProfile = {
  limit: 25,
  threshold: 25,
  modelContextTokens: 32768,
  greetings: { members: [41, 42] },
};
type App = Awaited<ReturnType<typeof fixture>>;
const count = (app: App) => app.db.prepare('SELECT count(*) FROM profile_facts').pluck().get();
const photoFixture = async () => {
  const { photoResponse } = await import('./helpers/vk-photos');
  return fixture({
    ...groupProfile,
    model: 'deepseek-v4.1-flash',
    photoFetch: async () => photoResponse(),
  });
};

test('обсуждение и запрет записи не запускают анкету. Старый инструмент записи недоступен', async () => {
  const app = await fixture(groupProfile);
  try {
    app.at(1000);
    const id = app.submit('Моя анкета\nИмя: Мария', 42);
    await app.journaled(id);
    const parent = app.message(id);
    for (const [index, text] of [
      'Мы обсуждали, как сохранить анкету?',
      'Не сохраняй эту анкету',
      'Автор попросил «запиши в профиль». Это цитата',
    ].entries()) {
      app.at(12000 * (index + 1));
      const input = app.submit(mention + ' ' + text, 41, parent);
      const trace = await app.trace(input, 5500);
      expect(trace.payload.tools).toEqual([]);
      expect(
        app.complete.mock.lastCall?.[0].tools?.find((t) => t.name === 'find_tools')?.description,
      ).not.toContain('save_participant_profile');
    }
    for (const [index, [text, args]] of (
      [
        ['Учти это в профиле автора', { source: 'current', order: 'Учти это в профиле автора' }],
        ['Не сохраняй эту анкету', { source: 'reply' }],
        ['Не сохраняй эту анкету', { source: 'reply', order: 'сохраняй эту анкету' }],
        ['Не сохраняй эту анкету', { source: 'reply', order: 'Не сохраняй эту анкету' }],
        ['Вот цитата «Сохрани анкету»', { source: 'reply', order: 'Сохрани анкету' }],
        ['Что здесь?', { source: 'reply', order: 'Учти это в профиле автора' }],
        ['Сохрани её анкету', {}],
      ] as const
    ).entries()) {
      app.at(50000 + index * 20000);
      const calls = app.complete.mock.calls.length;
      app.complete
        .mockResolvedValueOnce(
          call('find_tools', 'available', { query: 'save_participant_profile' }),
        )
        .mockResolvedValueOnce(call('save_participant_profile', 'write', args))
        .mockResolvedValue({ ...answer, text: 'Готово, записал.' });
      const input = app.submit('[club314|Пенёк] ' + text, 41, parent);
      const trace = await app.trace(input, 7500);
      expect(trace.payload.tools, text).not.toContainEqual(
        expect.objectContaining({ name: 'save_participant_profile', outcome: 'success' }),
      );
      expect(app.complete.mock.calls.length).toBeGreaterThanOrEqual(calls + 2);
      expect(app.sends.at(-1)?.text).not.toContain('Готово, записал.');
      expect(count(app)).toBe(0);
    }
    const proposal = app.sends.at(-1)!;
    const invalid = app.submit(save, 41, proposal);
    await app.journaled(invalid);
    await app.emptyPoll();
    expect(count(app)).toBe(0);
    expect(app.storage.profileFacts.read(app.scope, 'vk:41').facts).toEqual([]);
    expect(app.storage.profileFacts.read(app.scope, 'vk:42').facts).toEqual([]);
  } finally {
    await app.close();
  }
}, 30000);

test.each([41, 42])(
  'просьба в ответ на исходный текст без предварительного предложения сохраняет анкету автора %i один раз',
  async (author) => {
    const app = await fixture({
      ...groupProfile,
      model: 'deepseek-v4.1-flash',
      photoFetch: async () => new Response(null, { status: 404 }),
    });
    try {
      app.at(2000);
      const source = app.submit(
        'Моя анкета\nИмя: Алёна\nГород: Тула',
        author,
        undefined,
        peer,
        false,
        undefined,
        [photoAttachment(99)],
      );
      await app.journaled(source);
      const id = app.submit(save, 41, app.message(source));
      const trace = await app.trace(id, 8000);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(app.sends.at(-1)?.text).toContain('Записано полей — 2');
      app.replay(id);
      await app.emptyPoll();
      app.at(25000);
      const again = app.submit(save, 41, app.message(source));
      expect((await app.trace(again, 8000)).payload.publication.status).toBe('delivered');
      expect(app.sends.at(-1)?.text).toContain('Повторно ничего не записал');
      expect(app.complete).not.toHaveBeenCalled();
      expect(
        app.db
          .prepare(
            'SELECT user_id,field_key,value FROM profile_facts WHERE source_message_id=? ORDER BY field_key',
          )
          .all(String(source)),
      ).toEqual([
        { user_id: 'vk:' + author, field_key: 'city', value: 'Тула' },
        { user_id: 'vk:' + author, field_key: 'name', value: 'Алёна' },
      ]);
      expect(
        app.storage.profileFacts
          .read(app.scope, `vk:${author}`)
          .facts.map((f) => f.value)
          .sort(),
      ).toEqual(['Алёна', 'Тула']);
      expect(
        app.storage.profileFacts.read(app.scope, author === 42 ? 'vk:41' : 'vk:42').facts,
      ).toEqual([]);
    } finally {
      await app.close();
    }
  },
  20000,
);

test('просьба разобрать анкету с фото подтверждается только на оригинале, модель не получает полномочий записи', async () => {
  const app = await photoFixture();
  try {
    app.at(2000);
    const source = app.submit('', 42, undefined, peer, false, undefined, [photoAttachment(99)]);
    await app.journaled(source);
    app.complete
      .mockResolvedValueOnce(call('find_tools', 'describe', { query: 'save_participant_profile' }))
      .mockResolvedValueOnce(
        call('save_participant_profile', 'save', {
          source: 'reply',
          order: 'сохрани анкету',
          fields: [{ field: 'city', value: 'Пермь' }],
        }),
      )
      .mockResolvedValue({ ...answer, text: 'Записал в профиль.' });
    const id = app.submit('[club314|Пенёк] что на этом фото?', 41, app.message(source));
    expect((await app.trace(id, 8000)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)?.text).not.toMatch(/^(?:Записал в профиль|Анкету записал)/u);
    expect(app.complete.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(count(app)).toBe(0);
  } finally {
    await app.close();
  }
});

test.each(['читается', 'пусто', 'отзыв'] as const)(
  'распознавание фото только после команды, результат — %s',
  async (state) => {
    const app = await photoFixture();
    try {
      app.at(2000);
      const source = app.submit('', 42, undefined, peer, false, undefined, [photoAttachment(99)]);
      await app.journaled(source);
      app.complete.mockImplementation(async () => {
        if (state === 'отзыв')
          personalDataStore(app.storage).disable(app.scope, 'vk:42', app.start + 2000);
        return {
          ...answer,
          text: state === 'пусто' ? '' : 'Моя анкета\nИмя: Мария\nГород (только боту): Тула',
        };
      });
      const id = app.submit(save, 41, app.message(source));
      const trace = await app.trace(id, 8000);
      expect(app.complete).toHaveBeenCalledTimes(1);
      const request = app.complete.mock.calls[0]![0];
      expect(request.system).toContain('Прочитай только разборчивые поля');
      expect(request.messages.some((m) => m.role === 'user' && m.image)).toBe(true);
      expect(request.tools).toBeUndefined();
      const rows = app.db
        .prepare(
          'SELECT field_key,value,visibility FROM profile_facts WHERE source_message_id=? ORDER BY id',
        )
        .all(String(source));
      if (state === 'читается') {
        expect(trace.payload.publication.status).toBe('delivered');
        expect(app.sends.at(-1)?.text).toContain('Записано полей — 2');
        expect(app.sends.at(-1)?.text).not.toMatch(/Мария|Тула/u);
        expect(rows).toContainEqual({ field_key: 'name', value: 'Мария', visibility: 'chat' });
        expect(rows).toContainEqual({ field_key: 'city', value: '', visibility: 'bot' });
        expect(
          app.storage.profileFacts
            .read(app.scope, 'vk:42')
            .facts.some((f) => f.fieldKey === 'city'),
        ).toBe(false);
        app.at(22000);
        const again = app.submit(save, 41, app.message(source));
        await app.trace(again, 8000);
        expect(app.sends.at(-1)?.text).toContain('Повторно ничего не записал');
        expect(app.complete).toHaveBeenCalledTimes(1);
      } else {
        expect(rows).toEqual([]);
        expect(app.sends.at(-1)?.text).not.toContain('Сохранил анкету');
      }
    } finally {
      await app.close();
    }
  },
  20000,
);

test('просьба с собственным текстом и ложным подтверждением модели заканчивается инструкцией', async () => {
  const app = await fixture(groupProfile);
  try {
    app.at(2000);
    app.complete
      .mockResolvedValueOnce(call('find_tools', 'schema', { query: 'save_participant_profile' }))
      .mockResolvedValueOnce(
        call('save_participant_profile', 'write', {
          source: 'current',
          order: 'сохрани мою анкету',
        }),
      )
      .mockResolvedValue({ ...answer, text: 'Анкету записал.' });
    const id = app.submit('[club314|Пенёк] не сохраняй мою анкету\nИмя: Ольга');
    expect((await app.trace(id, 7000)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)?.text).not.toMatch(/^(?:Записал в профиль|Анкету записал)/u);
    expect(app.complete.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(count(app)).toBe(0);
  } finally {
    await app.close();
  }
});

test('ответ на реплику из другой группы при совпадении номера и автора не разрешает запись', async () => {
  const app = await fixture(groupProfile);
  try {
    const second = peer + 9;
    await app.connectGroup(second);
    app.at(2000);
    const source = app.submit('Имя: Анна', 42);
    await app.journaled(source);
    app.submit('Имя: Лена', 42, undefined, second, false, source);
    await app.emptyPoll();
    const foreign = app.message(source, second);
    expect(foreign.peer_id).toBe(second);
    const id = app.submit(save, 41, foreign);
    await app.journaled(id);
    await app.emptyPoll();
    await until(() => expect(app.sends.at(-1)?.text).toMatch(/сохран/iu));
    expect(count(app)).toBe(0);
    expect(app.sends.at(-1)?.text).toBe(submittedQuestionnaireHint);
  } finally {
    await app.close();
  }
});

test('пересылка, голос, недоступный оригинал и подмена автора не разрешают запись', async () => {
  const app = await fixture({
    ...groupProfile,
    voice: { fetch: async () => new Response('OggS') },
  });
  const voice = (transcript: string) => [
    {
      type: 'audio_message',
      audio_message: {
        id: 22,
        owner_id: 41,
        duration: 2,
        link_ogg: 'https://voice.userapi.com/sample.ogg',
        transcript_state: 'done',
        transcript,
      },
    },
  ];
  try {
    app.at(2000);
    const source = app.submit('Имя: Катя', 42);
    await app.journaled(source);
    const parent = app.message(source);
    const copy = app.submit('Имя: Вера', 41, undefined, peer, [parent]);
    await app.journaled(copy);
    const spoken = app.submit(
      'Имя: Рита',
      41,
      undefined,
      peer,
      false,
      undefined,
      voice('Имя: Рита'),
    );
    await app.journaled(spoken);
    const missing = app.submit('Имя: Настя', 42);
    await app.journaled(missing);
    const hidden = app.message(missing);
    app.hideVkMessage(missing);
    const cases = [
      () => app.submit(save),
      () => app.submit(save, 41, parent, peer, true),
      () => app.submit(save, 41, app.message(copy)),
      () => app.submit(save, 41, app.message(spoken)),
      () => app.submit(save, 41, { ...parent, from_id: 41 }),
      () => app.submit(save, 41, hidden),
      () => app.submit(save, 41, parent, peer, false, undefined, voice(save)),
      () => app.submit('[club314|Пенёк] сохрани анкету', 41, hidden),
    ];
    for (const [index, submit] of cases.entries()) {
      app.at(12000 * (index + 1));
      const before = app.sends.length;
      const id = submit();
      await app.journaled(id);
      await until(() => expect(app.sends.length, 'отказ ' + index).toBeGreaterThan(before));
      expect(app.sends.at(-1)?.text, 'отказ ' + index).toBe(submittedQuestionnaireHint);
      expect(count(app)).toBe(0);
    }
    const heard = app.submit('', 41, parent, peer, false, undefined, voice(save));
    await app.journaled(heard);
    await app.emptyPoll();
    expect(count(app)).toBe(0);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 20000);

test('режим молчания оставляет команду в журнале без исполнения, выключение приостанавливает журнал', async () => {
  const app = await fixture(groupProfile);
  try {
    app.at(1000);
    const source = app.submit('Имя: Аня', 42);
    await app.journaled(source);
    await app.storage.chats.update(app.scope, { responseMode: 'silent' });
    const silent = app.submit(save, 41, app.message(source));
    await app.journaled(silent);
    await app.storage.chats.update(app.scope, { enabled: false });
    const disabled = app.submit(save, 41, app.message(source));
    await app.emptyPoll();
    expect(
      (await app.storage.messages.list(app.scope, { limit: 100 })).map((row) => row.messageId),
    ).not.toContain(String(disabled));
    expect(count(app)).toBe(0);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('готовая анкета другого участника не подменяет ответ на активную пошаговую анкету', async () => {
  const app = await fixture(groupProfile);
  try {
    app.at(1000);
    const source = app.submit('Моя анкета\nИмя: Аня', 42);
    await app.journaled(source);
    app.submit('/анкета');
    const state = () =>
      app.db
        .prepare(
          "SELECT state,attempt FROM questionnaire_progress WHERE chat_id=? AND user_id='vk:41'",
        )
        .get(app.scope.chatId);
    await until(() => expect(state()).toMatchObject({ state: 'active' }));
    const before = state();
    app.at(2500);
    const id = app.submit(save, 41, app.message(source));
    expect((await app.trace(id, 8000)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)?.text).toContain('Сохранил анкету');
    expect(state()).toEqual(before);
    expect(app.storage.profileFacts.read(app.scope, 'vk:41').facts).toEqual([]);
    expect(app.storage.profileFacts.read(app.scope, 'vk:42').facts.map((f) => f.value)).toEqual([
      'Аня',
    ]);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('отказ автора от профиля и неясное авторство блокируют запись', async () => {
  const app = await fixture(groupProfile);
  try {
    app.at(1000);
    const ambiguous = app.submit('Анкета\nИмя: Лера\nАнкета\nИмя: Катя', 42);
    await app.journaled(ambiguous);
    const first = app.submit(save, 41, app.message(ambiguous));
    await app.trace(first, 8000);
    expect(count(app)).toBe(0);
    const source = app.submit('Имя: Оля', 42);
    await app.journaled(source);
    personalDataStore(app.storage).disable(app.scope, 'vk:42', app.start + 2000);
    app.at(22000);
    const second = app.submit(save, 41, app.message(source));
    await app.trace(second, 8000);
    expect(count(app)).toBe(0);
    expect(app.sends.at(-1)?.text).not.toContain('Сохранил анкету');
  } finally {
    await app.close();
  }
});

test('группа видит пустой результат для неподключённого инструмента и не может его зарегистрировать', async () => {
  const app = await fixture({ modelContextTokens: 32768 });
  try {
    app.complete
      .mockImplementationOnce(async (req) => {
        expect(req.tools?.find((t) => t.name === 'find_tools')?.description).not.toMatch(
          /install_tool|register_tool|панорам/u,
        );
        return call('find_tools', 'missing', { query: 'склейка панорам panorama_stitch' });
      })
      .mockImplementationOnce(async (req) => {
        expect(
          JSON.parse(req.messages.find((m) => m.role === 'tool' && m.callId === 'missing')!.text!)
            .tools,
        ).toEqual([]);
        return call('register_tool', 'install', { name: 'panorama_stitch' });
      })
      .mockImplementationOnce(async (req) => {
        expect(
          req.messages.find((m) => m.role === 'tool' && m.callId === 'install')?.text,
        ).toContain('denied');
        return { ...answer, text: 'Панораму тут склеить нечем.' };
      });
    const id = app.submit(mention + ' добавь инструмент для панорам и запусти его');
    const trace = (await app.trace(id, 7000)).payload;
    expect(app.sends.at(-1)?.text).toBe('Панораму тут склеить нечем.');
    // Имя выдуманной моделью операции не должно попадать в диагностику.
    expect(trace.tools.map(({ name, outcome }) => [name, outcome])).toEqual([
      ['find_tools', 'success'],
      ['unknown', 'denied'],
    ]);
    expect(JSON.stringify(trace)).not.toMatch(/register_tool|panorama_stitch/u);
  } finally {
    await app.close();
  }
});

test('пустое, повторное и скрытое поле не завышают число записей', () => {
  const parsed = submittedFields(
    'Имя: Мира\nГород:\nИмя (только боту): Мира\n2.\n3. Город:',
    [],
    [],
  );
  expect(parsed.fields).toEqual([{ field: 'name', value: 'Мира', private: true }]);
  expect(parsed.skipped).toBe(3);
});

test('частичная запись и откат сверяются с полями именно этого источника', async () => {
  const app = await fixture(groupProfile);
  try {
    app.at(1000);
    const source = app.submit('Имя: Алёна\nГород:\nХобби: —', 42);
    await app.journaled(source);
    const command = app.submit(save, 41, app.message(source));
    await app.trace(command, 8000);
    expect(app.sends.at(-1)?.text).toContain('частично');
    expect(app.sends.at(-1)?.text).toContain('Записано полей — 1');
    expect(count(app)).toBe(1);
    app.at(22000);
    const second = app.submit('Имя: Алёна\nГород: Самара', 41);
    await app.journaled(second);
    app.db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON profile_facts WHEN NEW.field_key='city'
      BEGIN SELECT RAISE(ABORT,'test'); END`);
    const failed = app.submit(save, 41, app.message(second));
    await app.trace(failed, 8000);
    expect(app.sends.at(-1)?.text).toContain('подтвердить не удалось');
    expect(count(app)).toBe(1);
    expect(app.storage.profileFacts.read(app.scope, 'vk:41').facts).toEqual([]);
  } finally {
    await app.close();
  }
}, 20000);

test('поиск человека по имени не подтверждает пустую анкету', async () => {
  const app = await fixture({
    modelContextTokens: 32768,
    toolMode: 'code',
    greetings: { members: [41, 42, 73] },
  });
  try {
    await app.storage.messages.append(app.scope, {
      chatId: app.scope.chatId,
      isGroupChat: true,
      role: 'user',
      timestamp: app.start - 1000,
      userId: 'vk:73',
      authorName: 'Артём Лесной',
      text: 'Всем привет!',
      messageId: 'greeting',
    });
    app.complete
      .mockResolvedValueOnce(
        call('run_code', 'find', {
          finish: true,
          code: 'return await callTool("participant_search", {query:"Артёма"})',
        }),
      )
      .mockResolvedValueOnce({
        ...answer,
        text: 'В анкете Артёма Лесного только имя, интересов не указано — пусто. Больше по нему в данных ничего нет.',
      });
    const trace = await app.trace(app.submit('Пенёк, покажи анкету Артёма'), 8500);
    expect(trace.payload.tools.map((t) => t.name)).toEqual(['participant_search', 'run_code']);
    const reply = app.sends.at(-1)?.text;
    expect(reply).toContain('/анкета показать @участник');
    expect(reply).toContain('VK');
    expect(reply).not.toMatch(/пусто|только имя|ничего нет/u);
    expect(app.db.prepare('SELECT 1 FROM questionnaire_progress').get()).toBeUndefined();
  } finally {
    await app.close();
  }
});
