import { test, expect } from 'vitest';
import { answer, chat, mention } from './helpers/application-response-fixture';
import { call, calls, feedback, read, result, task, trial } from './helpers/delegation-fixture';
import { estimateRequestInput } from '../src/core/context/budget';

test.each([
  [16000, 4],
  [32000, 4],
  [50000, 17],
] as const)(
  'окно %i, две независимые ветви, по %i зависимых чтений и один финал',
  async (modelContextTokens, count) => {
    const app = await trial({ modelContextTokens });
    try {
      for (const branch of ['маяк', 'катер']) {
        for (let page = 0; page < count; page++)
          await app.storage.messages.append(app.scope, {
            chatId: chat,
            userId: 'vk:73',
            isGroupChat: true,
            role: 'user',
            authorName: 'Саша',
            timestamp: app.start - 6000 + page,
            messageId: branch + page,
            text:
              branch +
              page +
              ' → ' +
              (page === count - 1
                ? branch === 'маяк'
                  ? '19:45'
                  : '320 руб'
                : branch + (page + 1)),
          });
      }
      app.main
        .mockResolvedValueOnce(
          calls(...['маяк', 'катер'].map((id) => task(id, ['history_search'], []))),
        )
        .mockImplementationOnce(async (r) => ({
          ...answer,
          text: feedback(r)
            .map((x) => x.answer)
            .join(' / '),
        }));
      app.helper.mockImplementation(async (r) => {
        const goal = JSON.parse(r.messages[0]!.text!).goal as string;
        const pages = read(r);
        const prior = pages.at(-1);
        const query = prior ? prior.data.messages[0].text.split(' → ')[1] : goal + '0';
        if (pages.length === count) return result(query, [prior.ref]);
        return calls(call('history_search', 'step' + pages.length, { query, limit: 1 }));
      });
      const trace = await app.trace(app.submit(mention + 'ж'.repeat(700)), 12000);
      const selectionSteps = modelContextTokens === 16000 ? 0 : 1;
      const helperSteps = 2 * (count + 1);
      const steps = selectionSteps + 2 + helperSteps;
      expect(trace.payload.summary).toMatchObject({ steps, attempts: steps });
      expect(app.requests()).toBe(1);
      expect(app.main).toHaveBeenCalledTimes(2);
      expect(app.helper).toHaveBeenCalledTimes(helperSteps);
      expect(app.db.prepare('SELECT count(*) FROM token_budget_attempts').pluck().get()).toBe(
        steps,
      );
      for (const [req] of app.helper.mock.calls) {
        expect(estimateRequestInput(req)).toBeLessThanOrEqual(64000);
        expect(req.maxOutputTokens).toBeGreaterThan(0);
        expect(req.maxOutputTokens).toBe(Math.floor(modelContextTokens / 5));
        expect(JSON.stringify(req.messages)).not.toContain('ж'.repeat(700));
      }
      expect(app.sends.map((s) => s.text)).toEqual(['19:45 / 320 руб']);
    } finally {
      await app.close();
    }
  },
  18000,
);
