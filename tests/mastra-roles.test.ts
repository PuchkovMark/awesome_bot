import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { modelEffort } from '../src/contracts/model-profile';
import { createModelClient } from '../src/app/mastra/model';
import { openMastra } from '../src/app/mastra/runtime';
import { completion, llmConfig, llmRequest } from './helpers/llm-http';

test('единый транспорт сохраняет назначения и вложенный вызов не меняет профиль родителя', async () => {
  const runtime = await openMastra();
  try {
    const calls: { model: string; reasoning_effort: string }[] = [];
    const fetch = async (_url: string, init: RequestInit) => {
      const wire = JSON.parse(String(init.body));
      calls.push(wire);
      if (calls.length === 1) {
        const helper = createModelClient(runtime, llmConfig, 'service', { fetch });
        const nested = await helper.complete(llmRequest());
        expect(nested).toHaveProperty('trace');
        expect('trace' in nested && nested.trace).toMatchObject({ role: 'service', effort: 'low' });
      }
      return Response.json(completion());
    };
    const main = new Set<string>(['answer', 'persona', 'document']);
    const roles = [
      'answer',
      'persona',
      'document',
      'gate',
      'helper',
      'recap',
      'profile',
      'questionnaire',
      'routing',
      'compression',
      'memory',
      'service',
    ] as const;
    expect(Object.keys(modelEffort).sort()).toEqual([...roles].sort());
    for (const role of roles) {
      const client = createModelClient(runtime, llmConfig, role, { fetch });
      const reply = await client.complete(llmRequest());
      expect(reply).toMatchObject({
        kind: 'complete',
        trace: { role, effort: main.has(role) ? 'max' : 'low' },
      });
    }
    expect(calls.map((call) => call.model)).toEqual(
      Array(roles.length + 1).fill('deepseek-v4.1-flash'),
    );
    expect(calls.map((call) => call.reasoning_effort)).toEqual([
      'max',
      'low',
      'max',
      'max',
      ...Array<string>(9).fill('low'),
    ]);
  } finally {
    await runtime.shutdown();
  }
});
test('транспорт недоступен рабочим модулям в обход адаптера Mastra', async () => {
  const files = await readdir('src', { recursive: true });
  const bypass: string[] = [];
  for (const path of files) {
    if (
      !path.endsWith('.ts') ||
      ['llm/client.ts', 'llm/index.ts', 'app/mastra/model.ts'].includes(path)
    )
      continue;
    if (/\b(?:createLlmClient|prepareLlmCall)\b/u.test(await readFile(join('src', path), 'utf8')))
      bypass.push(path);
  }
  expect(bypass).toEqual([]);
});
