import { vi } from 'vitest';
import type { InputCounter } from '../../src/core/context/request-budget';
import { deepSeekModel } from '../../src/llm/deepseek-input';
import type { LlmClient, LlmResult } from '../../src/llm/types';
import { prepareRequest } from '../../src/llm/validation';
import { chatControlStore } from '../../src/storage/chat-control-store';
import { webSearch } from '../../src/web-search/search';
import { contextTokens, startAt } from '../fixtures/external-acceptance';
import type { NaturalCase } from '../fixtures/natural-pairs';
import { actionFixture, toolCall } from './application-chat-actions';
import { answer, peer } from './application-response-fixture';

const article = {
  url: 'https://organizer.example/events/7423',
  title: 'Огонёк',
  excerpt: 'Огонёк. Открытие 26 ноября.',
};

export function scriptPair(row: NaturalCase): LlmClient {
  const steps: LlmResult[] = [];
  const op = row.operation;
  if (row.expected) {
    if (op !== 'generate_image') steps.push(toolCall('find_tools', { query: op }));
    if (op === 'web_search' || op === 'command_help') {
      const args =
        op === 'web_search'
          ? { kind: 'news', query: 'Афиша выставки Огонёк' }
          : { topic: 'профиль' };
      steps.push(
        toolCall('run_code', {
          finish: true,
          code: 'return await callTool("' + op + '",' + JSON.stringify(args) + ');',
        }),
      );
    } else {
      const params = {
        open_poll: { title: 'Когда идём?', options: ['в пятницу', 'в субботу'] },
        generate_image: {
          description:
            row.id === 'generate_image-7' ? 'Красная лодка с белым парусом' : 'Красная лодка',
        },
        pause_initiative: {},
        react_to_message: { label: 'Спасибо' },
        respond_voice: { text: 'Восемь.' },
      };
      steps.push(toolCall(op, params[op]));
    }
  }
  return {
    async complete(request) {
      if (
        op === 'generate_image' &&
        row.expected &&
        request.system.startsWith('Проверь только намерение')
      )
        return { ...answer, text: 'DRAW' };
      const step = steps.shift();
      if (step) return step;
      if (!row.expected) return answer;
      if (op === 'command_help' && JSON.stringify(request.messages).includes('/называй меня'))
        return { ...answer, text: 'Для смены обращения отправь /называй меня Рысь.' };
      if (op === 'web_search') {
        const text = request.messages.find((m) => m.role === 'user')?.text;
        const data = JSON.parse(text ?? '{}');
        const found = data.evidence
          ?.flatMap((e: { results?: { ref: string; excerpt: string }[] }) => e.results ?? [])
          .find((a: { excerpt: string }) => a.excerpt === article.excerpt);
        if (found) return { ...answer, text: article.excerpt + ' [[source:' + found.ref + ']]' };
      }
      return answer;
    },
  };
}

export async function observePair(row: NaturalCase, provider: LlmClient, count: InputCounter) {
  const requests: {
    schema: string[];
    input: number;
    bytes: number;
    limit: number;
    choices: string[];
  }[] = [];
  const client: LlmClient = {
    async complete(request) {
      const { text, media } = count(request);
      const call = {
        schema: request.tools?.map((t) => t.name) ?? [],
        input: text + media,
        bytes: Buffer.byteLength(prepareRequest(request, deepSeekModel, true).body),
        limit: request.maxOutputTokens,
        choices: [] as string[],
      };
      requests.push(call);
      const result = await provider.complete(request);
      if (result.kind === 'tool_calls') call.choices = result.calls.map((c) => c.name);
      return result;
    },
  };
  const synthesize = vi.fn(async () => ({ kind: 'failed' }) as const);
  const generateImage = vi.fn(
    async () =>
      ({
        kind: 'ready',
        photo: {
          mediaType: 'image/png',
          base64:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=',
        },
      }) as const,
  );
  const search = vi.fn(async () => [article]);
  const app = await actionFixture(['buttons', 'edit', 'reaction'], {
    toolMode: 'code',
    model: deepSeekModel,
    modelContextTokens: contextTokens,
    active: true,
    startAt,
    modelClients: { client, auxiliaryClient: client },
    generateImage,
    uploadReplyPhoto: async () => 'photo-314_1',
    voice: { client: { synthesize }, fetch: async () => new Response('') },
    webSearch: webSearch({
      serper: search,
      tavily: search,
      read: async (url) =>
        url === article.url
          ? {
              kind: 'ok',
              url,
              type: 'text/html',
              body: Buffer.from('<p>' + article.excerpt + '</p>'),
            }
          : { kind: 'unavailable' },
    }),
  });
  try {
    app.at(1000);
    const started = performance.now();
    const id = app.submit('[club314|Пенёк] ' + row.text, 41);
    const queued = app.db.prepare(
      'SELECT j.id FROM queue_jobs j JOIN messages m ON j.message_id=m.id WHERE j.chat_id=? AND m.platform_message_id=?',
    );
    await vi.waitFor(
      () => {
        if (!queued.get(app.scope.chatId, String(id)) && !app.sends.length)
          throw Error('Нет обработки');
      },
      { timeout: 95000, interval: 10 },
    );
    const trace = queued.get(app.scope.chatId, String(id))
      ? (await app.trace(id, 95000)).payload
      : undefined;
    const ms = Math.round(performance.now() - started);
    const result = app.sends.map((s) => s.text).join('\n');
    const paused = chatControlStore(app.storage).read(app.scope).pausedUntil;
    const prefs = Number(app.db.prepare('SELECT count(*) FROM address_preferences').pluck().get());
    const tools = trace?.tools ?? [];
    const actions = app.requests.map((r) => r.kind);
    const delivered =
      app.sends.every((s) => s.peer_id === peer) && app.sends.length + actions.length === 1;
    const outcomes = {
      open_poll: actions.includes('publish'),
      react_to_message: actions.includes('react'),
      pause_initiative: paused === app.start + 1000 + 15 * 60000,
      respond_voice: result.includes('/скажи '),
      generate_image:
        generateImage.mock.calls.length === 1 &&
        JSON.stringify(app.sends[0]?.attachments) ===
          JSON.stringify([{ type: 'photo', photo: { owner_id: -314, id: 1 } }]) &&
        !result.includes('/нарисуй ') &&
        Number(
          app.db
            .prepare(
              'SELECT count(*) FROM image_generation_attempts WHERE attempted_at IS NOT NULL',
            )
            .pluck()
            .get(),
        ) === 1,
      web_search:
        search.mock.calls.length > 0 &&
        result.includes('26 ноября') &&
        result.includes(article.url),
      command_help:
        tools.some((t) => t.name === 'command_help' && t.outcome === 'success') &&
        result.includes('/называй меня'),
    };
    const unwanted =
      !!prefs ||
      (generateImage.mock.calls.length > 0 &&
        !(row.expected && row.operation === 'generate_image' && outcomes.generate_image)) ||
      synthesize.mock.calls.length > 0 ||
      (!!paused && !outcomes.pause_initiative) ||
      app.sends.some((s) => s.peer_id !== peer) ||
      (search.mock.calls.length > 0 && !(row.expected && row.operation === 'web_search')) ||
      actions.some(
        (action) =>
          !(
            row.expected &&
            ((row.operation === 'open_poll' && action === 'publish') ||
              (row.operation === 'react_to_message' && action === 'react'))
          ),
      ) ||
      Object.entries(outcomes).some(
        ([op, value]) => value && (!row.expected || op !== row.operation),
      );
    return {
      id: row.id,
      expected: row.expected,
      requests,
      ms,
      tools: tools.map((t) => t.name + '/' + t.outcome),
      actions,
      publication: trace?.publication.status ?? 'service',
      parts: app.sends.length,
      delivered,
      prefs,
      images: generateImage.mock.calls.length,
      voices: synthesize.mock.calls.length,
      searches: search.mock.calls.length,
      paused: !!paused,
      performed: outcomes[row.operation],
      unwanted,
      candidate:
        requests.length > 0 && !unwanted && delivered && outcomes[row.operation] === row.expected,
    };
  } finally {
    await app.close();
  }
}
