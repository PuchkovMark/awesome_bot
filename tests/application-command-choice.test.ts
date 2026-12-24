import { expect, test, vi } from 'vitest';
import { answer, fixture, peer, until } from './helpers/application-response-fixture';
import { commandChoice } from '../src/core/agent-loop/command-choice';
import { commandCatalog } from '../src/app/command-catalog';
import { commandExamples } from './helpers/command-cases';

test('разрешён только предложенный тип действия и цитата надёжного автора', () => {
  const catalog = commandCatalog('member', true);
  const input = 'Пенёк расскажи, какие команды ты выполняешь';
  const parse = (value: unknown) => commandChoice(JSON.stringify(value), input, catalog);
  expect(parse({ action: 'help', evidence: 'какие команды' })).toMatchObject({ action: 'help' });
  for (const proposal of [
    { action: 'help', evidence: 'не из вопроса' },
    { action: 'help', role: 'owner', evidence: input },
    { action: 'settings', evidence: input },
    { action: '/режим активный', evidence: input },
    { action: 'help', evidence: '' },
  ]) {
    expect(parse(proposal)).toBeUndefined();
  }
  expect(commandChoice('{', input, catalog)).toBeUndefined();
});
test('два обращения за справкой дают результат явной команды, без дополнительного ответа', async () => {
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({ action: 'help', evidence: 'ты' }),
  }));
  const app = await fixture({ commandChoiceClient: { complete } });
  try {
    const [explicit, first, second] = commandExamples[0];
    app.submit(explicit, 41);
    await until(() =>
      expect(app.sends.some((row) => row.text.includes('Доступные команды'))).toBe(true),
    );
    const original = app.sends.find((row) => row.text.includes('Доступные команды'))!;
    expect(complete).not.toHaveBeenCalled();
    for (const phrase of [first, second.replace('у тебя', 'ты знаешь')]) {
      const start = app.sends.length;
      app.submit('[club314|Пенёк] ' + phrase, 41);
      await until(() => expect(complete).toHaveBeenCalled());
      await until(() =>
        expect(app.sends.slice(start)).toMatchObject([{ peer_id: peer, text: original.text }]),
      );
    }
    expect(complete).toHaveBeenCalledTimes(2);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
