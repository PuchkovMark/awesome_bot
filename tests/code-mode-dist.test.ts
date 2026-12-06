import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const exec = promisify(execFile);

test('собранный код запускает QuickJS и читает данные через интерфейс исполнителя', async () => {
  const { stdout } = await exec(process.execPath, [
    '--input-type=module',
    '-e',
    `import { runCode } from './dist/tools/code-mode.js';
     const result = await runCode('const v = await callTool("value"); return v.count + 1;',
       new AbortController().signal, async () => '{"count":1}');
     process.stdout.write(result ?? 'failed');`,
  ]);
  expect(stdout).toBe('2');
});
