import { productDecision } from '../core/agent-loop/product-conditions';
import { webSearch } from '../web-search/search';
import type { EvaluationResult } from './types';

/** Фиксированные ответы проверяют получателей, а не способность модели понять русский текст. */
export async function productConditionCheck(): Promise<EvaluationResult> {
  const sent: string[] = [];
  const selection = {
    mode: 'new',
    markets: ['wildberries', 'yandex_market', 'avito'],
    position: null,
    used: 'new',
  };
  const response = (data: unknown) =>
    ({ kind: 'complete', text: JSON.stringify(data), usage: { input: 411, output: 28 } }) as const;
  const checked = productDecision(response(selection));
  const search = webSearch({
    market: async (request) => {
      sent.push(request.marketplace);
      return 'unavailable';
    },
  })(new AbortController().signal, () => true);
  if (checked.kind === 'allowed' && checked.markets !== 'all') {
    const query = {
      kind: 'product' as const,
      query: 'Galaxy A56',
      allowedMarkets: checked.markets,
    };
    await search.search({ ...query, marketplace: 'ozon' });
    await search.search(query);
  }
  const narrowed = productDecision(response({ ...selection, mode: 'continue', markets: 'keep' }), {
    markets: ['avito'],
    allowUsed: true,
  });
  const checks = {
    noExcludedStore: sent.join(',') === 'wildberries,yandex_market,avito',
    withdrawUsed:
      narrowed.kind === 'allowed' && !narrowed.allowUsed && narrowed.markets[0] === 'avito',
    invalidList: productDecision(response({ ...selection, markets: [] })).kind === 'unavailable',
  };
  return {
    scenarioId: 'product-request-conditions',
    scenarioRevision: 1,
    model: null,
    prompt: null,
    reason: null,
    outcome: Object.values(checks).every(Boolean) ? 'passed' : 'failed',
    criteria: Object.entries(checks).map(([id, ok]) => ({
      id,
      outcome: ok ? 'passed' : 'failed',
      reason: ok ? 'matched' : 'mismatch',
    })),
  };
}
