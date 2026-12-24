import { expect, test } from 'vitest';
import { recapFixture, type Packet } from '../helpers/mastra-recap-fixture';

test.each([20_000, 50_000])(
  'длинный пересказ %i сообщений сохраняет порядок, факты и готовые части',
  async (count) => {
    const fixture = await recapFixture();
    try {
      const facts = new Map([
        [1, 'Встречаемся у арки.'],
        [count / 2, 'Проектор весит 3 кг.'],
        [count, 'Выход в 19:45.'],
      ]);
      const text = (id: number) => facts.get(id) ?? 'Подготовка ' + id;
      fixture.append(count, text);
      const marked = new Set(facts.values());
      const answer = ({ rows }: Packet) => {
        const facts = rows.flatMap(([number, , , line]) =>
          marked.has(line) ? [[line, number]] : [],
        );
        return facts.length ? { facts } : { facts, text: 'Обсуждали подготовку.' };
      };
      const start = performance.now();
      const first = await fixture.direct(answer);
      const elapsed = performance.now() - start;
      const calls = fixture.packets.length;
      const seen = fixture.packets.flatMap((p) => p.rows.map((r) => r[3]));
      expect(seen).toHaveLength(count);
      expect(seen.findIndex((line, i) => line !== text(i + 1))).toBe(-1);
      expect(first.ids).toHaveLength(count);
      expect(first.ids.findIndex((id, i) => id !== i + 1)).toBe(-1);
      for (const fact of facts.values()) expect(first.text.split(fact)).toHaveLength(2);
      const cached = await fixture.direct(answer);
      expect(cached.text).toBe(first.text);
      expect(fixture.packets).toHaveLength(calls);
      console.log(
        JSON.stringify({ count, calls, durationMs: Math.round(elapsed), cachedCalls: 0 }),
      );
    } finally {
      await fixture.close();
    }
  },
  300_000,
);
