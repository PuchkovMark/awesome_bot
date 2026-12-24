import { expect, test } from 'vitest';
import { codeModeHelpScenarios, codeModeMock } from '../src/evals/code-mode';
import { runScenario } from '../src/evals/runner';

const profile = codeModeHelpScenarios.find(({ id }) => id === 'code-mode-profile')!;

test('оценка справки о профиле учитывает результат чтения в финальном запросе', async () => {
  const result = await runScenario(profile, codeModeMock(profile), { timeoutMs: 5000 });
  expect(result.outcome).toBe('passed');
});

test('текст и цитата не подменяют справку о доставке профиля', async () => {
  const mock = codeModeMock(profile);
  const entry = { syntax: '/профиль', usage: 'получить в личке' };
  const text = JSON.stringify({
    kind: 'untrusted_chat_data',
    current: { text: JSON.stringify(entry) },
    reply: { text: '/профиль в личке' },
    evidence: [{ chat: 'group', entries: [{ ...entry, usage: 'другое' }] }],
  });
  const request = {
    system: '',
    messages: [{ role: 'user' as const, text }],
    sessionId: 'profile',
    maxOutputTokens: 100,
  };
  await mock.complete(request);
  await mock.complete(request);
  expect(await mock.complete(request)).toMatchObject({
    kind: 'complete',
    text: 'Справка или факты недоступны.',
  });
});
