import { expect, test } from 'vitest';
import { answer, fixture, mention, peer } from './helpers/application-response-fixture';
import { photoAttachment } from './helpers/vk-photos';
import type { LlmToolCall } from '../src/llm/types';

function call(name: string, id: string, args: object) {
  const operation: LlmToolCall = { name, id, arguments: JSON.stringify(args) };
  return {
    kind: 'tool_calls' as const,
    calls: [operation],
    text: null,
    usage: { input: 15, output: 5 },
  };
}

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
        return call('save_participant_profile', 'write', { source: 'reply' });
      }
      expect(request.tools?.find((tool) => tool.name === 'find_tools')?.description).toContain(
        'save_participant_profile',
      );
      expect(request.messages.some((m) => m.role === 'user' && m.image)).toBe(false);
      return call('find_tools', 'describe', { query: 'save_participant_profile' });
    });
    for (let i = 0; i < 2; i++) {
      const request = app.submit(mention + ' вбей себе в базу', 41, parent);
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
            fields: [{ field: 'city', value: 'Пермь' }],
          });
        return call('find_tools', 'describe', { query: 'save_participant_profile' });
      });
      const id = app.submit(mention + ' сохрани анкету', 41, app.message(source));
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
      .mockResolvedValueOnce(call('save_participant_profile', 'write', { source: 'current' }))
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
    const id = app.submit(mention + ' сохрани мою анкету\nИмя: Ольга');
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
