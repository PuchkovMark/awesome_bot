import { expect, test, vi } from 'vitest';
import { answer, fixture, mention } from './helpers/application-response-fixture';
import { dialogues } from './fixtures/intent-selection';
import { webSearch } from '../src/web-search/search';
test.each(dialogues.filter((c) => c.group === 'talk'))(
  '194. Без обязательных вызовов, $question',
  async (item) => {
    const search = vi.fn(async () => []);
    const app = await fixture({ threshold: 50, webSearch: webSearch({ serper: search }) });
    try {
      app.complete.mockResolvedValueOnce({ ...answer, text: item.fact.split('|')[0]! });
      const trace = await app.trace(app.submit(mention + ' ' + item.question), 7000);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(trace.payload.tools).toEqual([]);
      expect(app.complete).toHaveBeenCalledTimes(1);
      expect(search).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
  40000,
);
