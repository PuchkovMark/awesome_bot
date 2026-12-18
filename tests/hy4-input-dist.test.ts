import { execFileSync } from 'node:child_process';
import { test, expect } from 'vitest';
test('собранный счётчик Hy4 не загружает ресурсы по сети', () => {
  const script = `
 globalThis.fetch=()=>process.exit(2);
 const {loadHy4Counter,hy4Model}=await import('./dist/llm/hy4-input.js');
 const {prepareRequest}=await import('./dist/llm/validation.js');
 const count=await loadHy4Counter();
 const body=prepareRequest({system:'Система.',sessionId:'local',maxOutputTokens:65536,messages:[{role:'user',text:'Привет! Сегодня встреча. '.repeat(100)}]},hy4Model).body;
 console.log(count(body));
 `;
  expect(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 15000,
    }).trim(),
  ).toBe('726');
}, 18000);
