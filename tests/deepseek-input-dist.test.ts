import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';
test('готовая поставка считает локально, без сетевых загрузок', () => {
  const script = `
 globalThis.fetch=()=>{process.exit(2)};
 const {loadDeepSeekCounter,deepSeekModel}=await import('./dist/llm/deepseek-input.js');
 const count=(await loadDeepSeekCounter(deepSeekModel))();
 console.log(count({system:'Система.',sessionId:'test',maxOutputTokens:4096,messages:[{role:'user',text:'🪐 Привет! 你好'}]}).text);
 `;
  expect(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 12000,
    }).trim(),
  ).toBe('42');
}, 14000);
