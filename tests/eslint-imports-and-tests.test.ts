import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

const lint = new ESLint();
async function issues(code: string, filePath = 'tests/eslint-imports-and-tests.test.ts') {
  const [r] = await lint.lintText(code, { filePath });
  return r!.messages.map((m) => m.ruleId);
}
test('импорты обоих проектов и исполняемого скрипта', async () => {
  expect(await issues("import './missing'")).toEqual(['import-x/no-unresolved']);
  expect(await issues("export type { Bad } from './missing'")).toEqual(['import-x/no-unresolved']);
  expect(
    await issues("import {it} from 'vitest'; import {test} from 'vitest'; export {it,test}"),
  ).toContain('import-x/no-duplicates');
  expect(
    await issues(
      "import type { ChatId } from '../src/contracts/identifiers'; export type Id=ChatId",
    ),
  ).toEqual([]);
  expect(await issues("export const boot=()=>import('./main')", 'web/src/boot.ts')).toEqual([]);
  expect(await issues("export const boot=()=>import('./absent')", 'web/src/boot.ts')).toContain(
    'import-x/no-unresolved',
  );
  expect(await issues("import './eslint/platform-imports.mjs'", 'scripts/build-esm.mjs')).toEqual(
    [],
  );
  expect(await issues("import './eslint/missing.mjs'", 'scripts/build-esm.mjs')).toEqual([
    'import-x/no-unresolved',
  ]);
  for (const path of ['ops/stack/tests/token-times.mjs', 'docs/research/example/probe.mjs']) {
    expect(await issues("import '../../../dist/storage/index.js'", path)).toEqual([]);
    expect(await issues("import '../../../dist/storage/missing.js'", path)).toEqual([
      'import-x/no-unresolved',
    ]);
  }
});
test.each(['tests/eslint-unused.test.ts', 'web/tests/cabinet.test.tsx'])(
  'Vitest ловит отдельный запуск в %s',
  async (path) => {
    const run = (method: string) =>
      issues(`import {test} from 'vitest';test${method}('example',()=>{})`, path);
    expect(await run('.only')).toEqual(['vitest/no-focused-tests']);
    expect(await run('')).toEqual([]);
    expect(await run('.each([1])')).toEqual([]);
  },
);
