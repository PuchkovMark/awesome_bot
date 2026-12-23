import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import type { SearchProvider } from '../src/web-search/types';
import { runCode } from '../src/tools/code-mode';

const candidate = { url: 'https://cinema.example/movie', title: 'Премьера', excerpt: '' };
const query = { kind: 'facts', query: 'Календарь премьер' } as const;
const read = async (url: string) => ({
  kind: 'ok' as const,
  url,
  type: 'text/html',
  body: Buffer.from('<p>Премьера 18 декабря</p>'),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  // Встроенный AbortSignal.timeout в Node не следует часам Vitest.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const deadline = new AbortController();
    setTimeout(() => deadline.abort(new DOMException('timeout', 'TimeoutError')), ms);
    return deadline.signal;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test.each(['serper', 'tavily'] as const)(
  'поздний ответ %s завершается без резерва и повторной оплаты',
  async (provider) => {
    const late = Promise.withResolvers<[typeof candidate]>();
    const first = vi.fn<SearchProvider>(() => late.promise);
    const reserve = vi.fn<SearchProvider>(async () => []);
    const settle = vi.fn(() => true);
    const charge = vi.fn(() => settle);
    const source =
      provider === 'serper'
        ? { serper: first, tavily: reserve }
        : { serper: reserve, tavily: first };
    const api = webSearch({ ...source, read })(
      new AbortController().signal,
      () => true,
      undefined,
      undefined,
      undefined,
      charge,
    );
    const input = provider === 'tavily' ? { ...query, depth: 'advanced' as const } : query;
    const one = api.search(input, provider);
    const two = api.search(input, provider);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(first.mock.calls[0]?.[1].aborted).toBe(false);
    expect(reserve).not.toHaveBeenCalled();
    expect(api.stopped()).toBeUndefined();
    late.resolve([candidate]);
    expect((await one).found[0]?.excerpt).toContain('18 декабря');
    expect((await two).status).toBe('ok');
    expect(first).toHaveBeenCalledTimes(1);
    expect(reserve).not.toHaveBeenCalled();
    expect(charge).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledExactlyOnceWith(provider === 'tavily' ? 2 : 1);
  },
);

test.each(['error', 'empty', 'cancel', 'revoke'] as const)(
  'поиск после ожидания, исход %s',
  async (kind) => {
    const request = new AbortController();
    let current = true;
    const late = Promise.withResolvers<(typeof candidate)[]>();
    const reserve = vi.fn<SearchProvider>(async () => [candidate]);
    const page = vi.fn(read);
    const api = webSearch({ serper: () => late.promise, tavily: reserve, read: page })(
      request.signal,
      () => current,
    );
    const pending = api.search(query);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(reserve).not.toHaveBeenCalled();
    if (kind === 'cancel') request.abort();
    if (kind === 'revoke') current = false;
    if (kind === 'error') late.reject(new Error('transport'));
    if (kind === 'empty') late.resolve([]);
    if (kind === 'revoke') late.resolve([candidate]);
    const result = await pending;
    if (kind === 'cancel' || kind === 'revoke') {
      late.resolve([candidate]);
      expect(result.status).toBe('cancelled');
      expect(reserve).not.toHaveBeenCalled();
      expect(page).not.toHaveBeenCalled();
    } else {
      expect(result.status).toBe('ok');
      expect(reserve).toHaveBeenCalledTimes(1);
    }
  },
);

test('исполнитель ждёт поисковик дольше 30 с, затем ограничивает обычное чтение', async () => {
  const started = Promise.withResolvers<void>();
  const next = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<string>();
  const stuck = Promise.withResolvers<string>();
  const ctrl = new AbortController();
  let finished = false;
  const result = runCode(
    'await callTool("web_search", {}); return await callTool("history_read", {});',
    ctrl.signal,
    async (name) => {
      if (name === 'web_search') {
        started.resolve();
        return complete.promise;
      }
      next.resolve();
      return stuck.promise;
    },
    30_000,
  ).finally(() => {
    finished = true;
  });
  try {
    await started.promise;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(finished).toBe(false);
    complete.resolve('{}');
    await next.promise;
    await vi.advanceTimersByTimeAsync(30_001);
    expect(await result).toBeUndefined();
  } finally {
    ctrl.abort();
    complete.resolve('{}');
    stuck.resolve('{}');
  }
});
