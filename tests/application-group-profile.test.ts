import { expect, test } from 'vitest';
import { answer, fixture, mention, peer } from './helpers/application-response-fixture';
import { photoAttachment } from './helpers/vk-photos';
import type { LlmToolCall } from '../src/llm/types';
import { submittedFields } from '../src/core/questionnaire/submitted-form';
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

test('обсуждение и запрет записи не запускают анкету. Подмена источника отклоняется', async () => {
  const app = await fixture({
    limit: 20,
    threshold: 20,
    greetings: { members: [41, 42] },
    profileNotice: 'Сведения профиля обрабатываются в этой беседе.',
    modelContextTokens: 32768,
  });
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
      ).toContain('save_participant_profile');
    }
    for (const [index, [text, args]] of (
      [
        ['Учти это в профиле автора', { source: 'current', order: 'Учти это в профиле автора' }],
        ['Не сохраняй эту анкету', { source: 'reply' }],
        ['Не сохраняй эту анкету', { source: 'reply', order: 'сохраняй эту анкету' }],
        ['Вот цитата «Сохрани анкету»', { source: 'reply', order: 'Сохрани анкету' }],
        ['Что здесь?', { source: 'reply', order: 'Учти это в профиле автора' }],
      ] as const
    ).entries()) {
      app.at(50000 + index * 20000);
      app.complete
        .mockResolvedValueOnce(
          call('find_tools', 'available', { query: 'save_participant_profile' }),
        )
        .mockResolvedValueOnce(call('save_participant_profile', 'write', args))
        .mockResolvedValueOnce(answer);
      const wrong = app.submit('[club314|Пенёк] ' + text, 41, parent);
      const trace = await app.trace(wrong, 7500);
      expect(trace.payload.tools, text).toContainEqual(
        expect.objectContaining({ name: 'save_participant_profile', outcome: 'denied' }),
      );
    }
    expect(app.storage.profileFacts.read(app.scope, 'vk:41').facts).toEqual([]);
    expect(app.storage.profileFacts.read(app.scope, 'vk:42').facts).toEqual([]);
  } finally {
    await app.close();
  }
});

test('отзыв доступа автором анкеты между выдачей инструмента и вызовом останавливает запись', async () => {
  const app = await fixture({
    greetings: { members: [41, 42] },
    profileNotice: 'Сведения профиля обрабатываются в этой беседе.',
    modelContextTokens: 32768,
  });
  try {
    app.at(1000);
    const id = app.submit('Моя анкета\nИмя: Мария', 42);
    await app.journaled(id);
    app.at(2000);
    let disclosed = false;
    app.complete
      .mockResolvedValueOnce(call('find_tools', 'lookup', { query: 'save_participant_profile' }))
      .mockImplementationOnce(async (request) => {
        disclosed = !!request.tools?.some((tool) => tool.name === 'save_participant_profile');
        personalDataStore(app.storage).disable(app.scope, 'vk:42', app.start + 2000);
        return call('save_participant_profile', 'save', {
          source: 'reply',
          order: 'Это для профиля автора',
        });
      })
      .mockResolvedValueOnce(answer);
    const input = app.submit('[club314|Пенёк] Это для профиля автора', 41, app.message(id));
    const trace = await app.trace(input, 8000);
    expect(disclosed).toBe(true);
    expect(trace.payload.tools).not.toContainEqual(
      expect.objectContaining({ name: 'save_participant_profile', outcome: 'success' }),
    );
    expect(app.db.prepare('SELECT count(*) FROM profile_facts').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
});

test('текст анкеты при недоступном фото сохраняется её автору и повтор получает квитанцию', async () => {
  const app = await fixture({
    model: 'deepseek-v4.1-flash',
    greetings: { members: [41, 42] },
    profileNotice: 'Сведения профиля обрабатываются в этой беседе.',
    photoFetch: async () => new Response(null, { status: 404 }),
    modelContextTokens: 32768,
  });
  try {
    app.at(2000);
    const source = app.submit(
      'Моя анкета\nИмя: Алёна\nГород: Тула',
      42,
      undefined,
      peer,
      false,
      undefined,
      [photoAttachment(99)],
    );
    await app.journaled(source);
    const parent = app.message(source);
    const receipts: unknown[] = [];
    let order = '';
    app.complete.mockImplementation(async (request) => {
      const result = request.messages.find((m) => m.role === 'tool' && m.callId === 'write');
      if (result) {
        receipts.push(JSON.parse(result.text!));
        return { ...answer, text: 'Анкету учёл.' };
      }
      const described = request.messages.find((m) => m.role === 'tool' && m.callId === 'describe');
      if (described) {
        expect(JSON.parse(described.text!).tools[0].parameters.properties.source.enum).toContain(
          'reply',
        );
        expect(request.tools?.map((tool) => tool.name)).toContain('save_participant_profile');
        return call('save_participant_profile', 'write', { source: 'reply', order });
      }
      expect(request.tools?.find((tool) => tool.name === 'find_tools')?.description).toContain(
        'save_participant_profile',
      );
      expect(request.messages.some((m) => m.role === 'user' && m.image)).toBe(false);
      return call('find_tools', 'describe', { query: 'save_participant_profile' });
    });
    for (order of ['Это для профиля, учти у автора', 'вбей себе в базу']) {
      const request = app.submit('[club314|Пенёк] ' + order, 41, parent);
      const trace = await app.trace(request, 7500);
      expect(
        trace.payload.tools.map((t) => t.name),
        JSON.stringify({
          result: trace.payload.resultKind,
          preparation: trace.payload.preparationFailure,
          route: trace.payload.route,
          catalog: app.complete.mock.calls[0]?.[0].tools?.find((tool) => tool.name === 'find_tools')
            ?.description,
          context: trace.payload.context?.reply,
        }),
      ).toContain('save_participant_profile');
      expect(trace.payload.preparationFailure).toBe('photo_unavailable');
      expect(trace.payload.publication.status).toBe('delivered');
    }
    expect(receipts).toEqual([
      { status: 'saved', recorded: 2, duplicate: 0, skipped: 0 },
      { status: 'saved', recorded: 0, duplicate: 2, skipped: 0 },
    ]);
    expect(
      app.db
        .prepare(
          'SELECT user_id,field_key,value FROM profile_facts WHERE source_message_id=? ORDER BY field_key',
        )
        .all(String(source)),
    ).toEqual([
      { user_id: 'vk:42', field_key: 'city', value: 'Тула' },
      { user_id: 'vk:42', field_key: 'name', value: 'Алёна' },
    ]);
    expect(
      app.storage.profileFacts
        .read(app.scope, 'vk:42')
        .facts.map((fact) => fact.value)
        .sort(),
    ).toEqual(['Алёна', 'Тула']);
    expect(app.storage.profileFacts.read(app.scope, 'vk:41').facts).toEqual([]);
  } finally {
    await app.close();
  }
}, 20000);

test.each([true, false])(
  'запись по снимку использует разборчивые поля с оригинала, читается=%s',
  async (legible) => {
    const { photoResponse } = await import('./helpers/vk-photos');
    const app = await fixture({
      model: 'deepseek-v4.1-flash',
      modelContextTokens: 32768,
      greetings: { members: [41, 42] },
      profileNotice: 'Обработка профилей в этой беседе.',
      photoFetch: async () => photoResponse(),
    });
    try {
      app.at(2000);
      const source = app.submit('', 42, undefined, peer, false, undefined, [photoAttachment(99)]);
      await app.journaled(source);
      let receipt: Record<string, unknown> | undefined;
      app.complete.mockImplementation(async (request) => {
        if (request.system.includes('Прочитай только разборчивые поля')) {
          expect(request.messages.some((m) => m.role === 'user' && m.image)).toBe(true);
          return {
            ...answer,
            text: legible ? 'Моя анкета\nИмя: Мария\nГород (только боту): Тула' : '',
          };
        }
        const result = request.messages.find((m) => m.role === 'tool' && m.callId === 'save');
        if (result) {
          receipt = JSON.parse(result.text!);
          return {
            ...answer,
            text: legible ? 'Записал анкету.' : 'Буквы не разобрал. Пришли анкету текстом.',
          };
        }
        if (request.tools?.some((t) => t.name === 'save_participant_profile'))
          return call('save_participant_profile', 'save', {
            source: 'reply',
            order: 'сохрани анкету',
            fields: [{ field: 'city', value: 'Пермь' }],
          });
        return call('find_tools', 'describe', { query: 'save_participant_profile' });
      });
      const id = app.submit('[club314|Пенёк] сохрани анкету', 41, app.message(source));
      const trace = await app.trace(id, 8000);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(receipt).toMatchObject({
        status: legible ? 'saved' : 'no_readable_fields',
        recorded: legible ? 2 : 0,
      });
      const rows = app.db
        .prepare(
          'SELECT field_key,value,visibility FROM profile_facts WHERE source_message_id=? ORDER BY id',
        )
        .all(String(source));
      if (legible) {
        expect(rows).toContainEqual({ field_key: 'name', value: 'Мария', visibility: 'chat' });
        expect(rows).toContainEqual({ field_key: 'city', value: '', visibility: 'bot' });
        expect(JSON.stringify(rows)).not.toContain('Пермь');
        expect(
          app.storage.profileFacts
            .read(app.scope, 'vk:42')
            .facts.some((f) => f.fieldKey === 'city'),
        ).toBe(false);
      } else expect(rows).toEqual([]);
    } finally {
      await app.close();
    }
  },
  15000,
);

test('после отказа провайдера по размеру модель получает автора, профильную квитанцию и может закончить без второй записи', async () => {
  const app = await fixture({
    modelContextTokens: 32768,
    greetings: { members: [41] },
    profileNotice: 'Сведения обрабатываются в беседе.',
  });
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
      .mockImplementationOnce(async (req) => {
        expect(req.messages.find((m) => m.role === 'tool' && m.callId === 'write')?.text).toContain(
          'saved',
        );
        return { kind: 'error', code: 'context_length', message: 'provider context' };
      })
      .mockImplementationOnce(async (req) => {
        const data = JSON.parse(req.messages[0]!.text!);
        expect(data.current.text).toContain('Ольга');
        expect(JSON.stringify(data.evidence)).toContain('saved');
        expect(JSON.stringify(data.evidence)).toContain('write');
        return { ...answer, text: 'Анкету записал.' };
      });
    const id = app.submit('[club314|Пенёк] сохрани мою анкету\nИмя: Ольга');
    const trace = (await app.trace(id, 7000)).payload;
    expect(trace.contextRecovery).toBe(true);
    expect(trace.publication.status).toBe('delivered');
    expect(app.sends.at(-1)?.text).toBe('Анкету записал.');
    expect(
      app.db
        .prepare('SELECT count(*) FROM profile_facts WHERE source_message_id=?')
        .pluck()
        .get(String(id)),
    ).toBe(1);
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
