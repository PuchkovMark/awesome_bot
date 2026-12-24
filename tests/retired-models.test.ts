import { test, expect } from 'vitest';
import { loadApplicationConfig } from '../src/config/application';
import { fitModelWindow } from '../src/core/context/model-window';
import { createLlmClient } from '../src/llm/client';
import { llmConfig } from './helpers/llm-http';

const limits = { window: 1048576, maxInput: 983040, maxOutput: 65536 };
test('малый выход не расширяет вход, учитываются независимые квоты', () => {
  const fit = (input: number, requestedOutput: number, remaining = limits.window as number) =>
    fitModelWindow({ ...limits, input, requestedOutput, remaining });
  expect(fit(983040, 65536)).toBe(65536);
  expect(fit(983041, 65535)).toBe(0);
  expect(fit(1, 65537)).toBeLessThan(65537);
  expect(fit(100, 65536, 180)).toBe(80);
  expect(fitModelWindow({ ...limits, maxInput: 1199, input: 1200, requestedOutput: 1 })).toBe(0);
});

test('старые назначения отклоняются до запуска', () => {
  const load = (recap = '', delegation = '') =>
    loadApplicationConfig({
      env: {
        VK_TOKEN: 'vk',
        VK_GROUP_ID: '44',
        BOT_OWNER_ID: 'vk:3',
        OPENCODE_API_KEY: 'key',
        LLM_MODEL: 'deepseek-v4.1-flash',
        DATABASE_PATH: 'test.sqlite',
        MESSAGE_RETENTION_DAYS: '30',
        LLM_SESSION_SECRET: 'distinct-secret',
        LLM_RECAP_MODEL: recap,
        LLM_DELEGATION_MODEL: delegation,
      },
      readFile: () => '',
    }).config;
  expect(load().llm.model).toBe('deepseek-v4.1-flash');
  for (const old of ['hy4-flash', 'claude-haiku-5-5']) {
    expect(() => createLlmClient({ ...llmConfig, model: old })).toThrow();
    expect(() => load(old)).toThrow();
    expect(() => load('', old)).toThrow();
  }
  expect(() => load('unsupported')).toThrow();
  expect(() => load('', 'unsupported')).toThrow();
});
