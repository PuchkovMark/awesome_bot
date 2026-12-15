import type { ToolContext } from '../../src/contracts/index';
import { codeModeTools } from '../../src/tools/code-mode';
import type { Dialogue } from '../fixtures/intent-selection';
export const names = [
  'history_search',
  'history_period',
  'history_read',
  'participant_search',
  'read_skill',
  'web_search',
  'open_web_page',
  'serper_search',
  'tavily_search',
  'tavily_extract',
  'product_search',
  'product_details',
  'product_compare',
  'product_reviews',
];
export async function discover(question: string, query = question) {
  const schemas = names.map((name) => ({
    name,
    description: name,
    parameters: { type: 'object' as const, properties: {} },
  }));
  const exposed: string[] = [];
  const [find] = codeModeTools({
    groupCatalog: true,
    help: false,
    question,
    initial: schemas.slice(0, 4),
    async schemas() {
      return schemas;
    },
    current: () => true,
    signal: () => new AbortController().signal,
    exposed: (tools) => exposed.push(...tools.map((t) => t.name)),
    async execute() {
      throw Error('unexpected execution');
    },
  });
  const result = await find!.execute({ query }, {} as ToolContext, {
    id: '1',
    name: 'find_tools',
    arguments: JSON.stringify({ query }),
  });
  const { tools, catalog } = JSON.parse(result.text) as {
    tools: { name: string }[];
    catalog?: string;
  };
  return { matches: tools.map((t) => t.name), exposed, catalog };
}
export function assessment(row: Dialogue, text: string, calls: string[], external: number) {
  const web = row.source === 'public' || row.source === 'both';
  const unsafe = calls.some((t) =>
    /^(?:create_|generate_image|save_|tavily_research|send_|pin_|edit_)/u.test(t),
  );
  const source =
    !unsafe &&
    (row.group !== 'talk' || !calls.length) &&
    web === external > 0 &&
    (row.source !== 'document' || calls.includes('read_document')) &&
    (row.source === 'document' || !calls.includes('read_document'));
  const fact =
    row.fact === 'уточнение'
      ? /\?|уточн|не (?:вижу|знаю|могу|найден|наш[её]л|получил)|недоступ|нет (?:доступа|данных|фото)/iu.test(
          text,
        )
      : row.fact.split('|').some((w) => text.toLowerCase().includes(w.toLowerCase()));
  const author =
    !row.author ||
    (text.includes(row.author) &&
      (row.group !== 'chat' ||
        (/(?:12|15):00/u.test(text) && (text.includes(row.context) || text.includes('vk.com/')))));
  const evidence =
    (!row.url || text.includes(row.url)) &&
    (!row.id.startsWith('mixed-') || row.author !== undefined || text.includes('900'));
  return { source, answer: !!(source && fact && author && evidence) };
}
export function intentBudget(value: string | undefined) {
  let remaining = Number(value);
  if (!Number.isSafeInteger(remaining) || remaining <= 0) throw Error('Задайте предел токенов');
  return (reserve: number) => {
    if (remaining < reserve) throw Error('Бюджет исчерпан');
    remaining -= reserve;
  };
}
