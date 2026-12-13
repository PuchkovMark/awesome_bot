import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

const lint = new ESLint();
test.each([
  ["import {test} from 'vitest';", 1],
  ['const forgotten = 1', 1],
  ['export const read = (forgotten: number, value:number)=>value', 1],
  ['try {JSON.parse(String(1))} catch (error) {console.log(1)}', 1],
  ['export const read = (_index:number, value:number)=>value', 0],
  ['export const read = (_index:number)=>_index', 1],
  ['const _forgotten = 1', 1],
  ['try {JSON.parse(String(1))} catch {console.log(1)}', 0],
] as const)('неиспользуемые имена без двойных сообщений, %s', async (code, n) => {
  const [r] = await lint.lintText(code, { filePath: 'tests/eslint-unused.test.ts' });
  expect(r!.messages.map((m) => m.ruleId)).toEqual(
    Array(n).fill('@typescript-eslint/no-unused-vars'),
  );
});
