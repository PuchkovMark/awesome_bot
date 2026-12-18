import { expect, test } from 'vitest';
import { estimateRequestInput } from '../src/core/context/budget';
import { answer, chat, fixture, mention } from './helpers/application-response-fixture';

test.each([1_000_000, 220_000])(
  'журнал длиннее 128 тысяч токенов, окно %i. Числа, поправка и исходный вопрос доходят до ответа',
  async (modelContextTokens) => {
    const f = await fixture({
      model: 'deepseek-v4.1-flash',
      modelContextTokens,
      summaryFragmentSize: 250,
    });
    try {
      const markers = [
        'Заказ 1717.',
        'Поправка от 16 декабря. Теперь 238 вместо 218.',
        'Код 3939.',
      ];
      const fill = 'а'.repeat(1530);
      for (let n = 0; n < 120; n++)
        await f.storage.messages.append(f.scope, {
          chatId: chat,
          role: 'user',
          messageId: String(10000 + n),
          userId: 'vk:41',
          authorName: 'Гость',
          timestamp: Date.now() - 120 + n,
          text:
            (n === 0
              ? markers[0]
              : n === 58
                ? markers[1]
                : n === 119
                  ? markers[2]
                  : 'Строка ' + n) +
            ' ' +
            fill,
        });
      const compact = modelContextTokens === 220000;
      if (compact)
        f.complete.mockImplementationOnce(async (req) => {
          const early = JSON.parse(req.messages[0]!.text!).earlier as { text: string }[];
          return {
            ...answer,
            text: JSON.stringify({
              facts: markers
                .map((quote) => ({
                  source: early.findIndex((row) => row.text.includes(quote)) + 1,
                  quote,
                }))
                .filter((v) => v.source > 0)
                .concat([{ source: 1, quote: 'Подмена 555.' }]),
            }),
          };
        });
      f.complete.mockResolvedValueOnce({ ...answer, text: 'Заказ 1717 на сумму 238. Код 3939.' });
      const started = performance.now();
      await f.trace(f.submit(mention + ' сверь заказ с последней поправкой'), 20000);
      const requests = f.complete.mock.calls.map(([r]) => r);
      const inputs = requests.map(estimateRequestInput);
      if (process.env.PENEK_MEASURE === '1')
        console.info(
          JSON.stringify({
            modelContextTokens,
            inputs,
            outputs: requests.map((r) => r.maxOutputTokens),
            elapsed: Math.round(performance.now() - started),
          }),
        );
      expect(requests).toHaveLength(compact ? 2 : 1);
      for (const request of requests)
        expect(estimateRequestInput(request) + request.maxOutputTokens).toBeLessThanOrEqual(
          modelContextTokens,
        );
      const last = requests.at(-1)!;
      const visible = JSON.stringify(last.messages);
      for (const marker of markers) expect(visible.includes(marker)).toBe(true);
      expect(visible.includes('сверь заказ')).toBe(true);
      expect(visible.includes('Подмена 555')).toBe(false);
      if (compact) expect(inputs.at(-1)!).toBeLessThan(modelContextTokens * 0.6);
      else expect(inputs[0]).toBeGreaterThan(128000);
      expect(f.sends.map((m) => m.text)).toEqual(['Заказ 1717 на сумму 238. Код 3939.']);
    } finally {
      await f.close();
    }
  },
  35000,
);
