import { expect, test, vi } from 'vitest';
import { commandSamples, evaluateCommands, sampleContext } from '../src/evals/penek-commands';
import { commandCatalog } from '../src/app/command-catalog';
import { commandChoice } from '../src/core/agent-loop/command-choice';
import { answer } from './helpers/application-response-fixture';

test('каждый предложенный вариант команды имеет независимый пример и ограничение выбора', () => {
  const known = new Set(
    [true, false].flatMap((group) => commandCatalog('owner', group).map((row) => row.action)),
  );
  expect(new Set(commandSamples.map(([action]) => action))).toEqual(known);
  for (const [action, text, argument] of commandSamples) {
    const { entry, actions, group } = sampleContext(action);
    const raw = JSON.stringify({ action, evidence: text, argument });
    for (const phrase of [text, 'Пенёк ' + text, 'пожалуйста ' + text])
      expect(commandChoice(raw, phrase, actions), action).toEqual({
        action,
        ...(argument && { argument }),
      });
    expect(commandChoice(raw, 'Он сказал «' + text + '»', actions)).toBeUndefined();
    expect(commandChoice(raw, 'Он сказал „' + text + '“', actions)).toBeUndefined();
    if (entry.minimumRole)
      expect(commandChoice(raw, text, commandCatalog('member', group))).toBeUndefined();
    if (entry.textOnly) expect(commandChoice(raw, text + '?', actions)).toBeUndefined();
    expect(
      commandChoice(
        JSON.stringify({ action, evidence: text, argument: 'чужие данные' }),
        text,
        actions,
      ),
    ).toBeUndefined();
  }
});
test('ограничение бюджета проверяется до вызова клиента', async () => {
  const complete = vi.fn(async () => answer);
  const report = await evaluateCommands({ complete }, 'test', 1);
  expect(complete).not.toHaveBeenCalled();
  expect(report.rows.every((row) => row.actual === 'budget' && !row.correct)).toBe(true);
});
