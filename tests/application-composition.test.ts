import { expect, test, vi } from 'vitest';
import { openStorage, scopeFor } from './helpers/connection-scope';
import type { ChannelAdapter } from '../src/contracts';
import type { CapabilitySnapshot } from '../src/contracts/capabilities';
import { createMediaServices } from '../src/app/media-services';
import { estimateRequestInput } from '../src/core/context/budget';
import { codeSchemas, nativeSchemas } from '../src/app/model-tools/catalog';
import type { LlmToolDescription } from '../src/llm/types';

const request = { system: '', sessionId: 'test', maxOutputTokens: 32, messages: [] };
const schemas = (...names: string[]): LlmToolDescription[] =>
  names.map((name) => ({ name, description: name, parameters: { type: 'object' } }));
const names = (items: readonly LlmToolDescription[]) => items.map((t) => t.name);
test('открытие схем и ограничения места не добавляют отсутствующее действие', () => {
  const input = {
    request,
    limit: 9000,
    groupCatalog: true,
    reserve: 512,
    initial: schemas('find_tools', 'run_code'),
    available: schemas('history_read', 'create_reminder', 'read_topic'),
    native: schemas('respond_topic'),
    discoveredWrites: new Set(['create_file']),
    offerSkill: false,
    directImageRequest: false,
    wantsFile: false,
    creationSchema: undefined,
    topicReading: true,
  };
  const first = codeSchemas(input);
  expect(names(first.offered)).toEqual(['find_tools', 'run_code', 'read_topic', 'respond_topic']);
  for (const tool of input.available) expect(first.offered[0]?.description).toContain(tool.name);
  const second = codeSchemas({ ...input, discoveredWrites: new Set(['create_reminder']) });
  expect(names(second.offered)).toEqual([
    'find_tools',
    'run_code',
    'create_reminder',
    'read_topic',
    'respond_topic',
  ]);
  expect(codeSchemas({ ...input, limit: 1 })).toEqual({
    offered: [],
    noRoom: names(first.offered),
  });
  expect(input.initial[0]?.description).toBe('find_tools');
});
test('нативные схемы первого запроса, явного поиска и тесного окна', () => {
  const input = {
    request,
    initial: schemas('delegate', 'history_read', 'read_topic', 'chat_recap'),
    histories: schemas('history_read'),
    topics: schemas('read_topic'),
    recap: schemas('chat_recap'),
    explicit: false,
    focused: true,
    firstPrivate: true,
    hasTopics: false,
    modelInputLimit: 8192,
  };
  const first = nativeSchemas(input);
  expect(names(first.offered)).toEqual(['history_read', 'read_topic', 'chat_recap']);
  expect(first.offered[0]?.description).toContain('only the current message');
  expect(nativeSchemas({ ...input, explicit: true }).offered).toEqual(input.initial);
  expect(nativeSchemas({ ...input, modelInputLimit: 1 })).toEqual({
    offered: [],
    noRoom: names(first.offered),
  });
});
test('в тесном окне справка сокращается с сохранением параметров и всех операций', () => {
  const initial = schemas(
    'participant_changes',
    'participant_card',
    'history_search',
    'delegate',
  ).map((t) => ({ ...t, description: t.name.repeat(20) }));
  const input = {
    request,
    initial,
    histories: schemas('history_search'),
    topics: [],
    recap: [],
    explicit: false,
    focused: false,
    firstPrivate: false,
    hasTopics: false,
  };
  const cost = estimateRequestInput({ ...request, tools: initial });
  const tight = nativeSchemas({ ...input, modelInputLimit: cost + 1535 });
  expect(tight.noRoom).toEqual([]);
  expect(names(tight.offered)).toEqual(names(initial));
  expect(tight.offered.map((t) => t.parameters)).toEqual(initial.map((t) => t.parameters));
  expect(estimateRequestInput({ ...request, tools: tight.offered })).toBeLessThan(cost);
  expect(nativeSchemas({ ...input, modelInputLimit: cost + 1536 }).offered).toEqual(initial);
});
test.each([true, false])(
  'подключение медиа и текущая версия уведомления, группа %s',
  async (group) => {
    const storage = await openStorage(':memory:');
    try {
      const scope = scopeFor(storage, 'vk:1');
      const disclosed = vi.fn((_scope: unknown, version?: number) => version === 2);
      const onboarding = {
        configureDocuments: vi.fn(),
        configureImageGeneration: vi.fn(),
        configureWebSearch: vi.fn(),
        configureWeather: vi.fn(),
        weatherDisclosed: vi.fn(),
        imageGenerationDisclosed: disclosed,
        documentDisclosed: disclosed,
        webSearchDisclosed: disclosed,
      };
      const capabilities = vi.fn();
      const common = {
        storage,
        onboarding,
        channel: { capabilities } as unknown as ChannelAdapter,
        logger: { event: vi.fn() },
        group: () => group,
      };
      const config = { databasePath: ':memory:' };
      const off = createMediaServices({ ...common, config, dependencies: {} });
      expect(off.searchService).toBeUndefined();
      expect(off.documents).toBeUndefined();
      expect(off.imageService).toBeUndefined();
      const generateImage = vi.fn();
      const on = createMediaServices({
        ...common,
        config: { ...config, documents: true },
        dependencies: { generateImage },
      });
      expect(onboarding.configureDocuments).toHaveBeenCalledOnce();
      expect(onboarding.configureImageGeneration).toHaveBeenCalledOnce();
      expect(onboarding.configureWebSearch).not.toHaveBeenCalled();
      const caps = {
        support: { uploadPhoto: 'supported', uploadDocument: 'unsupported' },
      } as CapabilitySnapshot;
      expect(on.describeMedia({ scope, disclosureVersion: 1 }, caps)).toContain('недоступно');
      const help = on.describeMedia({ scope, disclosureVersion: 2 }, caps);
      expect(help).toContain('Самостоятельный рисунок');
      expect(help.includes('на беседу')).toBe(group);
      expect(help).toContain('Отправка документов в этом чате недоступна');
      expect(help).not.toContain('Word (DOCX)');
      const files = on.describeMedia(
        { scope, disclosureVersion: 2 },
        {
          ...caps,
          support: { ...caps.support, uploadPhoto: 'unsupported', uploadDocument: 'supported' },
        },
      );
      expect(files).toContain('Word (DOCX)');
      expect(files).toContain('TXT');
      expect(files).toContain('Генерация рисунков в этом чате недоступна');
      expect(capabilities).not.toHaveBeenCalled();
      expect(generateImage).not.toHaveBeenCalled();
    } finally {
      await storage.close();
    }
  },
);

test('при нехватке места прогноз остаётся в каталоге и доступен следующим прямым вызовом', () => {
  const initial = schemas('find_tools', 'run_code');
  const available = schemas('get_weather');
  const input = {
    request,
    limit: 8000,
    groupCatalog: true,
    reserve: 3000,
    initial,
    available,
    native: [],
    discoveredWrites: new Set<string>(),
    offerSkill: false,
    creationSchema: undefined,
    topicReading: false,
  };
  const wide = codeSchemas(input);
  expect(names(wide.offered)).toContain('get_weather');
  const limit = estimateRequestInput({ ...request, tools: wide.offered }) + input.reserve - 1;
  const narrow = codeSchemas({ ...input, limit });
  expect(names(narrow.offered)).toEqual(['find_tools', 'run_code']);
  expect(narrow.offered[0]?.description).toContain('get_weather');
  expect(
    names(codeSchemas({ ...input, limit, discoveredWrites: new Set(['get_weather']) }).offered),
  ).toContain('get_weather');
  expect(
    names(
      codeSchemas({ ...input, available: [], discoveredWrites: new Set(['get_weather']) }).offered,
    ),
  ).not.toContain('get_weather');
});
