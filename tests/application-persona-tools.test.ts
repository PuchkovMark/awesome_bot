import { contextSeparator } from '../src/core/context/budget';
import { expect, test, vi } from 'vitest';
import type { PersonaReplies, ReplyPurpose } from '../src/contracts/persona-reply';
import type { GenerateImage } from '../src/contracts/image-generation';
import type { LlmClient } from '../src/llm/types';
import { conditionInstruction } from '../src/core/agent-loop/product-conditions';
import { defaultPersonaId } from '../src/core/personas/catalog';
import { webSearch } from '../src/web-search/search';
import { answer, fixture, group, mention, until } from './helpers/application-response-fixture';
import { searchTurn } from './helpers/search-turn';

const question = 'Ищи этот телефон только на Ozon, но на Ozon ничего не отправляй.';
const marker = 'А всё-таки можно спросить у магазина или поищем в том, что уже есть?';
function writer(kind: ReplyPurpose, text: string) {
  return vi.fn<PersonaReplies>(async (input) => ({
    origin: 'model',
    chatId: input.chatId,
    text: input.kind === kind ? text : input.text,
    version: { area: 'global', kind: 'persona', key: defaultPersonaId, version: 1 },
    current: () => true,
  }));
}

test.each([true, false])(
  'основная модель видит действующие условия паузы, active=%s',
  async (active) => {
    const personaReplies = writer('notice', 'Повторная формулировка не нужна.');
    const app = await fixture({ active, personaReplies, modelContextTokens: 32768 });
    try {
      personaReplies.mockClear();
      const id = app.submit(mention + ' Если я попрошу помолчать, что случится?');
      await app.trace(id, 14000);
      const system = app.complete.mock.calls[0]![0].system;
      expect(system).toContain('Режим беседы — ' + (active ? 'активный' : 'обычный'));
      expect(system).toContain('Только в активном режиме /помолчи');
      expect(system).toContain('15 минут');
      expect(system.indexOf('Режим беседы')).toBeLessThan(system.lastIndexOf(contextSeparator));
      expect(system).toContain('На обращения продолжаешь отвечать.');
      expect(app.sends.at(-1)?.text).toBe(answer.text);
      expect(personaReplies).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
  30000,
);

test.each(['NO', 'INVALID'] as const)(
  'проверка рисунка %s передаёт только исход автору ответа',
  async (verdict) => {
    const kind = verdict === 'NO' ? 'drawingDenied' : 'drawingUnknown';
    const text = 'Уточним, нужен ли сейчас рисунок?';
    const personaReplies = writer(kind, text);
    const generateImage = vi.fn<GenerateImage>();
    const app = await fixture({
      personaReplies,
      generateImage,
      uploadReplyPhoto: async () => 'photo-' + group + '_45',
    });
    try {
      app.complete
        .mockResolvedValueOnce({
          kind: 'tool_calls',
          text: null,
          usage: answer.usage,
          calls: [
            {
              id: 'call',
              name: 'generate_image',
              arguments: '{"description":"секретное описание"}',
            },
          ],
        })
        .mockResolvedValueOnce({ ...answer, text: verdict });
      const id = app.submit(mention + ' Не рисуй ничего.');
      expect((await app.trace(id, 14000)).payload.publication.status).toBe('delivered');
      const calls = personaReplies.mock.calls.filter(([request]) => request.kind === kind);
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(calls[0])).not.toContain('секретное');
      expect(app.sends.at(-1)?.text).toBe(text);
      expect(generateImage).not.toHaveBeenCalled();
      expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(
        0,
      );
    } finally {
      await app.close();
    }
  },
  30000,
);

test('в личке отказ от рисунка формулирует выбранный Чипсик без второго вызова и передачи описания', async () => {
  const wording = vi.fn<LlmClient['complete']>(async () => ({
    ...answer,
    text: 'О чём поболтаем?\n{{data}}',
  }));
  const generateImage = vi.fn<GenerateImage>();
  const app = await fixture({
    modelContextTokens: 64000,
    personaClient: { complete: wording },
    generateImage,
    uploadReplyPhoto: async () => 'photo-' + group + '_45',
  });
  try {
    const hello = app.submit('Привет', 41, undefined, 41);
    await until(() => expect(app.sends.some((item) => item.peer_id === 41)).toBe(true));
    await app.trace(hello, 14000, 41);
    app.submit('/персонаж Чипсик', 41, undefined, 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('отвечает Чипсик'));
    const question = 'Так что же обсудим, раз кисти отдыхают?';
    wording.mockClear().mockResolvedValueOnce({ ...answer, text: question });
    app.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        usage: answer.usage,
        calls: [
          { id: 'call', name: 'generate_image', arguments: '{"description":"секретное описание"}' },
        ],
      })
      .mockResolvedValueOnce({ ...answer, text: 'NO' });
    const id = app.submit('Не рисуй ничего.', 41, undefined, 41);
    const trace = await app.trace(id, 14000, 41);
    expect(trace.payload.tools.map((tool) => tool.name)).toContain('generate_image');
    const request = wording.mock.calls[0]![0];
    expect(JSON.stringify(request.messages)).toContain('Чипсик');
    expect(JSON.stringify(request.messages)).toContain('Разрешения на платный рисунок нет');
    expect(JSON.stringify(request.messages)).not.toContain('секретное');
    expect(request.tools).toBeUndefined();
    expect(wording).toHaveBeenCalledOnce();
    expect(app.sends.at(-1)?.text).toBe('Заказ на рисунок не запущен. ' + question);
    expect(generateImage).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 30000);

test('разметка после каталога не изображает сбой поиска и не открывает Ozon', async () => {
  const serper = vi.fn(async () => []);
  const personaReplies = writer('searchNotCalled', marker);
  const app = await fixture({ personaReplies, webSearch: webSearch({ serper }) });
  try {
    app.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        usage: answer.usage,
        calls: [{ id: 'schema', name: 'find_tools', arguments: '{"query":"web_search"}' }],
      })
      .mockResolvedValueOnce({
        ...answer,
        text: '<｜DSML｜ calls><｜DSML｜ invoke name="web_search">не передавать',
      });
    const id = app.submit(mention + ' ' + question);
    const trace = await app.trace(id, 14000);
    expect(trace.payload.tools.map((t) => t.name)).toEqual(['find_tools']);
    const calls = personaReplies.mock.calls.filter(([input]) => input.kind === 'searchNotCalled');
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].context).toContain(question);
    expect(JSON.stringify(calls[0])).not.toContain('DSML');
    expect(serper).not.toHaveBeenCalled();
    expect(app.sends.at(-1)?.text).toBe(marker);
  } finally {
    await app.close();
  }
}, 30000);

test('запрет обращения в магазин нельзя выдать за недоступность товара', async () => {
  const market = vi.fn(async () => []);
  const personaReplies = writer('searchClarify', marker);
  const app = await fixture({
    personaReplies,
    taskChoiceClient: {
      complete: async (r) => ({
        ...answer,
        text: r.system === conditionInstruction ? '{"mode":"clarify"}' : '{"mode":"direct"}',
      }),
    },
    webSearch: webSearch({ market }),
  });
  try {
    const turn = await searchTurn(
      app,
      question,
      'product_search',
      { query: 'Galaxy A56' },
      () => 'Товара нет.',
    );
    expect(
      personaReplies.mock.calls.filter(([input]) => input.kind === 'searchClarify'),
    ).toHaveLength(1);
    expect(market).not.toHaveBeenCalled();
    expect(turn.sent.text).toBe(marker);
  } finally {
    await app.close();
  }
}, 30000);
