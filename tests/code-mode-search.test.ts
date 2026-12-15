import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import type { ToolContext } from '../src/contracts/index';
import { codeModeTools } from '../src/tools/code-mode';
import {
  groupSkillInstruction,
  groupSkillTool,
  selectGroupSkill,
  webGuidanceNeeded,
} from '../src/tools/group-skills';

const products = ['product_search', 'product_compare', 'product_details', 'product_reviews'];
const web = [
  'serper_search',
  'tavily_search',
  'web_search',
  'open_web_page',
  'tavily_extract',
  'tavily_research',
  ...products,
];
const available = [
  'participant_changes',
  'participant_search',
  'participant_card',
  'history_search',
  'history_read',
  'history_period',
  'generate_image',
  ...web,
];

function catalog(names = available, group = true, question = '', read?: () => Promise<string>) {
  const [find, run] = codeModeTools({
    help: false,
    groupCatalog: group,
    question,
    async schemas() {
      return names.map((name) => ({
        name,
        description: name,
        parameters: { type: 'object', properties: {} },
      }));
    },
    current: () => true,
    signal: () => new AbortController().signal,
    async execute(name, _args, issued) {
      if (!issued.some((tool) => tool.name === name)) return { outcome: 'denied', text: '{}' };
      return { outcome: 'success', text: read ? await read() : JSON.stringify({ name }) };
    },
  });
  const invoke = (tool: NonNullable<typeof find>, args: object) =>
    tool.execute({ ...args }, {} as ToolContext, {
      id: 'test',
      name: tool.name,
      arguments: JSON.stringify(args),
    });
  return {
    async search(query: string): Promise<string[]> {
      const reply = await invoke(find!, { query });
      return JSON.parse(reply.text).tools.map((t: { name: string }) => t.name);
    },
    script(code: string) {
      return invoke(run!, { code, finish: true });
    },
  };
}

test('исходные фразы 185 и точные имена проходят через find_tools', async () => {
  const rows = readFileSync('docs/research/185-penek-search/find-tools.csv', 'utf8')
    .trim()
    .split('\n')
    .slice(1);
  expect(rows).toHaveLength(16);
  const original = catalog(
    available.filter(
      (name) => !products.includes(name) && !['tavily_extract', 'tavily_research'].includes(name),
    ),
  );
  const current = catalog();
  for (const row of rows) {
    const [query, expected] = row.split(',');
    for (const port of [original, current]) {
      expect(await port.search(query!), query).toEqual([]);
      expect(await port.search(expected!), query).toEqual([expected]);
    }
  }
});

test.each([
  ['подешевле на ВБ', 'product_compare'],
  ['сравни цены на WB и Ozon', 'product_compare'],
  ['что пишут про второй?', 'product_reviews'],
  ['на что жалуются у второго?', 'product_reviews'],
  ['Яндекс.Маркет', 'product_search'],
  ['карточка товара', 'product_details'],
  ['карточка участника', 'participant_card'],
  ['погода на выходных', 'web_search'],
  ['выход из группы', 'participant_changes'],
  ['кто вышел из беседы?', 'participant_changes'],
  ['что мы решили?', 'history_search'],
  ['проверь в интернете', 'web_search'],
  ['найди фото', 'serper_search'],
  ['нарисуй картинку', 'generate_image'],
  ['фрагмент страницы', 'tavily_extract'],
  ['подробное исследование', 'tavily_research'],
])('справка «%s» не открывает %s до явного выбора', async (query, expected) => {
  const port = catalog();
  expect(await port.search(query)).toEqual([]);
  expect(await port.search(expected)).toEqual([expected]);
});

test('свободный запрос не меняет выданные операции', async () => {
  const port = catalog(['web_search', 'history_search'], true, 'новость про сайт');
  await port.search('ссылка');
  const code = 'return await callTool("web_search",{});';
  expect(JSON.parse((await port.script(code)).text)).not.toMatchObject({ name: 'web_search' });
  await port.search('web_search');
  expect(JSON.parse((await port.script(code)).text)).toMatchObject({ name: 'web_search' });
});

test('отзыв доступа во время загрузки каталога не оставляет выданную схему', async () => {
  const exposed: string[] = [];
  let valid = true;
  const [find] = codeModeTools({
    help: false,
    current: () => valid,
    signal: () => new AbortController().signal,
    async schemas() {
      valid = false;
      return [{ name: 'web_search', description: 'поиск', parameters: { type: 'object' } }];
    },
    exposed(items) {
      exposed.push(...items.map((item) => item.name));
    },
    async execute() {
      throw Error('unexpected_execution');
    },
  });
  const result = await find!.execute({ query: 'WB' }, {} as ToolContext, {
    id: 'x',
    name: 'find_tools',
    arguments: '{}',
  });
  expect(result.outcome).toBe('denied');
  expect(exposed).toEqual([]);
});

test.each([true, false])(
  'недоступное или неполное имя не открывает чужих чтений, группа=%s',
  async (group) => {
    const port = catalog(['history_search', 'web_search', 'command_help'], group);
    for (const name of [
      'tavily_search',
      'product_reviews',
      'hidden_web_search',
      'web_search_more',
      'compare_verify_offer',
      'tavily_research',
    ]) {
      expect(await port.search(name)).toEqual([]);
    }
    expect(await port.search('WB')).toEqual(group ? [] : ['web_search']);
  },
);

test('общий размер отчёта чтений удерживается до 8192 байт даже без return', async () => {
  const port = catalog(products, true, '', async () => JSON.stringify({ text: 'я'.repeat(2100) }));
  await port.search('product_details');
  const single = 'await callTool("product_details");';
  expect(await port.script(single)).toMatchObject({ readyForAnswer: true });
  expect(await port.script(single.repeat(2))).toMatchObject({
    budgetExhausted: true,
    outcome: 'failed',
  });
});

test('превышение на один байт во втором чтении не превращает первое в полный ответ', async () => {
  let amount = 8192;
  const port = catalog(products, true, '', async () => JSON.stringify('x'.repeat(amount++ - 2)));
  await port.search('product_search');
  const read = 'await callTool("product_search");';
  expect(await port.script('return ' + read)).toMatchObject({ readyForAnswer: true });
  amount = 8192;
  expect(await port.script(read.repeat(2))).toMatchObject({
    budgetExhausted: true,
    outcome: 'failed',
  });
});

test('новые веб-чтения попадают в резервный результат, даже если скрипт не вернул JSON', async () => {
  const newReads = [...products, 'tavily_extract', 'tavily_research'];
  const port = catalog();
  for (const name of newReads) await port.search(name);
  const result = await port.script(
    newReads.map((name) => 'await callTool("' + name + '");').join(''),
  );
  expect(result.readyForAnswer).toBe(true);
  expect(JSON.parse(result.text)).toEqual(newReads.map((name) => ({ name })));
});

test('выбор навыка ограничен реальными операциями, инструкции не раскрывают скрытые имена', async () => {
  const full = { web, image: true, experimental: true };
  const reduced = { web: ['web_search', 'open_web_page'], image: false };
  expect(selectGroupSkill(full, 'поищи на Маркете', false)).toBe('product-search');
  expect(selectGroupSkill(full, 'какая погода в субботу?', false)).toBe('local-plans');
  expect(selectGroupSkill(full, 'Сколько стоит билет на концерт?', false)).toBe('local-plans');
  expect(selectGroupSkill(full, 'сверь две публикации', false)).toBe('source-check');
  expect(selectGroupSkill(full, 'нарисуй фото', true)).toBe('image-generation');
  expect(selectGroupSkill(reduced, 'нарисуй фото', true)).toBeUndefined();
  expect(selectGroupSkill({ web, image: true }, 'Подбери на ВБ', false)).toBe('web-search');
  expect(groupSkillInstruction('web-search', reduced)).toContain('web_search');
  expect(groupSkillInstruction('web-search', reduced)).not.toMatch(/serper|tavily|read_skill/i);
  expect(groupSkillInstruction('product-search', reduced)).toBe('');
  expect(groupSkillTool({ image: false, web: [] })).toBeUndefined();
  const skill = groupSkillTool(reduced)!;
  expect(
    await skill.execute({ name: 'product-search' }, {} as ToolContext, {
      id: 'x',
      name: 'read_skill',
      arguments: '{}',
    }),
  ).toMatchObject({ outcome: 'denied' });
});

test.each([
  'Как дела?',
  'Сколько сейчас времени?',
  'О чём говорили в чате?',
  'Что мы решили про афишу?',
  'Кто писал про Озон?',
  'Артём написал «найди фото»',
  'Артём написал «найди товар на WB»',
])('не подставляем веб-навык на «%s»', (text) => {
  expect(webGuidanceNeeded(text)).toBe(false);
  expect(selectGroupSkill({ web, image: true, experimental: true }, text, false)).toBeUndefined();
});
