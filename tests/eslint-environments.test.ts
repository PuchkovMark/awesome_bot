import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

const lint = new ESLint();
test('Node.js и браузер имеют разные глобальные имена, формат принадлежит Prettier', async () => {
  const script = await lint.calculateConfigForFile('scripts/check.mjs');
  const api = await lint.calculateConfigForFile('backend/src/server.ts');
  expect(api.languageOptions.globals).toHaveProperty('process');
  expect(api.languageOptions.globals).not.toHaveProperty('window');
  expect(api.rules['@typescript-eslint/no-floating-promises'][0]).toBe(2);
  const page = await lint.calculateConfigForFile('web/src/main.tsx');
  expect(script.languageOptions.globals).toHaveProperty('process');
  expect(script.languageOptions.globals).not.toHaveProperty('window');
  expect(page.languageOptions.globals).toHaveProperty('window');
  expect(page.languageOptions.globals).not.toHaveProperty('process');
  expect(page.rules.indent[0]).toBe(0);
  const errors = async (filePath: string, code: string) =>
    (await lint.lintText(code, { filePath })).flatMap((r) => r.messages.map((m) => m.ruleId));
  expect(await errors('scripts/check.mjs', 'process.stdout.write(window.name)')).toEqual([
    'no-undef',
  ]);
  expect(await errors('web/src/main.tsx', 'window.name = process.platform')).toEqual([
    'no-restricted-globals',
  ]);
  expect(await errors('web/tests/cabinet.test.tsx', 'document.title = window.name')).toEqual([]);
  expect(
    await errors('src/core/index.ts', `export type {VK} from 'vk-io'; void import('vk-io');`),
  ).toContain('boundaries/platform-imports');
});
