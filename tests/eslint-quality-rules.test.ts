import { createRequire } from 'node:module';
import { ESLint } from 'eslint';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import { expect, test } from 'vitest';

const promise: ESLint.Plugin = createRequire(import.meta.url)('eslint-plugin-promise');
const probe = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [
    {
      plugins: { sonarjs, unicorn, promise },
      rules: {
        'sonarjs/no-all-duplicated-branches': 'error',
        'sonarjs/cognitive-complexity': ['error', 15],
        'unicorn/no-array-callback-reference': 'error',
        'unicorn/no-invalid-fetch-options': 'error',
        'promise/no-multiple-resolved': 'error',
      },
    },
  ],
});
async function issues(code: string, lint = probe) {
  const [result] = await lint.lintText(code, { filePath: 'scripts/example.mjs' });
  expect(result!.fatalErrorCount).toBe(0);
  return result!.messages.map((m) => m.ruleId);
}
const cases = [
  [
    'sonarjs/no-all-duplicated-branches',
    'function f(a){if(a){return 1}else{return 1}}',
    'function f(a){if(a){return 1}else{return 2}}',
  ],
  [
    'sonarjs/cognitive-complexity',
    'function f(){if(a){if(b){if(c){if(d){if(e){if(f){g()}}}}}}}',
    'function f(){if(a&&b)g()}',
  ],
  [
    'unicorn/no-array-callback-reference',
    '["1","2"].map(parseInt)',
    '["1","2"].map(x=>parseInt(x,10))',
  ],
  [
    'unicorn/no-invalid-fetch-options',
    'fetch(url,{method:"GET",body:"x"})',
    'fetch(url,{method:"POST",body:"x"})',
  ],
  [
    'promise/no-multiple-resolved',
    'new Promise((resolve,reject)=>{resolve(1);reject(2)})',
    'new Promise((resolve,reject)=>{if(ok)resolve(1);else reject(2)})',
  ],
] as const;
test.each(cases)('изолированная проба %s', async (rule, invalid) => {
  expect(await issues(invalid)).toEqual([rule]);
});

test.each(cases)('безопасная пара %s', async (_rule, _invalid, valid) => {
  expect(await issues(valid)).toEqual([]);
});
test('общий запрет ссылок отсекает и функцию с единственным параметром', async () => {
  expect(await issues('const transform=x=>Number(x);["1"].map(transform)')).toEqual([
    'unicorn/no-array-callback-reference',
  ]);
});
test('одинаковые условия обнаруживает основной набор', async () => {
  const lint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [{ rules: { 'no-dupe-else-if': 'error' } }],
  });
  expect(await issues('if(a)f(); else if(a)g()', lint)).toEqual(['no-dupe-else-if']);
  expect(await issues('if(a)f(); else if(b)g()', lint)).toEqual([]);
});

test('штатный набор отделяет дефекты от сигналов для ручного разбора', async () => {
  const lint = new ESLint();
  for (const [rule, invalid, valid] of cases) {
    const expected = rule.includes('complexity')
      ? []
      : [rule.includes('callback-reference') ? 'no-restricted-syntax' : rule];
    const complete = (code: string) =>
      'const a=1,b=1,c=1,d=1,e=1,g=()=>1,url="https://example.invalid",ok=true;void [a,b,c,d,e,g,url,ok]; ' +
      code +
      (code.startsWith('function') ? ';void f' : '');
    expect(await issues(complete(invalid), lint)).toEqual(expected);
    expect(await issues(complete(valid), lint)).toEqual([]);
  }
  expect(await issues('["1","2"].map(Number.parseInt)', lint)).toEqual(['no-restricted-syntax']);
  expect(await issues('const transform=x=>Number(x);["1"].map(transform)', lint)).toEqual([]);
  expect(await issues('const a=[1];const i=0;void a[i]', lint)).toEqual([]);
  const [dictionary] = await lint.lintText(
    'export function read(key:"a"|"b"){const d={a:1,b:2};return d[key]}',
    { filePath: 'tests/eslint-quality-rules.test.ts' },
  );
  expect(dictionary!.messages).toEqual([]);
}, 30000);
