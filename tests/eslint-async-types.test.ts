import { ESLint } from 'eslint';
import { expect, test } from 'vitest';
const lint = new ESLint();
async function issues(code: string, filePath = 'tests/eslint-async-types.test.ts') {
  const [r] = await lint.lintText(code, { filePath });
  expect(r!.fatalErrorCount).toBe(0);
  return r!.messages.map((m) => m.ruleId);
}
test('ожидание и перехват отклонения проверяются с типами обоих проектов', async () => {
  for (const file of ['tests/eslint-async-types.test.ts', 'web/src/main.tsx']) {
    expect(await issues('export async function f(){await 1}', file)).toEqual([
      '@typescript-eslint/await-thenable',
    ]);
    expect(
      await issues('export async function f(){try{return Promise.reject(1)}catch{return 0}}', file),
    ).toEqual(['@typescript-eslint/return-await']);
    expect(
      await issues(
        'export async function f(){try{return await Promise.reject(1)}catch{return 0}}',
        file,
      ),
    ).toEqual([]);
  }
}, 30000);
test('исполнитель Promise не асинхронный и не возвращает значение', async () => {
  expect(await issues('export const p=new Promise(async resolve=>{resolve(1)})')).toContain(
    'no-async-promise-executor',
  );
  expect(await issues('export const p=new Promise(resolve=>resolve(1))')).toEqual([
    'no-promise-executor-return',
  ]);
  expect(await issues('export const p=new Promise(resolve=>{resolve(1)})')).toEqual([]);
});

test('асинхронные предикаты и обработчики с потерянным результатом', async () => {
  expect(await issues('[1].filter(async n=>n>0)')).toEqual([
    '@typescript-eslint/no-misused-promises',
  ]);
  expect(await issues('export const cb:()=>void=async()=>{await Promise.resolve()}')).toEqual([
    '@typescript-eslint/no-misused-promises',
  ]);
  expect(await issues('export const cb:()=>void=()=>{Promise.reject(1).catch(()=>{})}')).toEqual(
    [],
  );
});

test('void не скрывает отказ и обработанная цепочка допустима', async () => {
  for (const prefix of ['', 'void ']) {
    expect(await issues(prefix + 'Promise.reject(1)')).toEqual([
      '@typescript-eslint/no-floating-promises',
    ]);
    expect(await issues(prefix + 'Promise.resolve(1).then(n=>n+1).catch(()=>0)')).toEqual([]);
  }
});
