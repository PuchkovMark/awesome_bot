import { spawnSync } from 'node:child_process';
import { Mastra } from '@mastra/core/mastra';
import { expect, test, vi } from 'vitest';
import { fixture, mention, peer, until } from './helpers/application-response-fixture';

test('собранная Mastra запускается и завершается без сети, внешнего журнала и рабочих процессов', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw Error('unexpected network'); };
    const { openMastra } = await import('./dist/app/mastra/runtime.js');
    const runtime = await openMastra();
    await runtime.shutdown();
    if (calls) throw Error('unexpected request');
  `,
    ],
    { env: {}, encoding: 'utf8', timeout: 15000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe('');
  expect(result.stdout).toBe('');
  expect(result.status).toBe(0);
}, 20000);

test('один экземпляр обслуживает личку и группу до остановки приложения', async () => {
  const shutdown = vi.spyOn(Mastra.prototype, 'shutdown');
  try {
    const f = await fixture({ model: 'deepseek-v4.1-flash', modelContextTokens: 32768 });
    try {
      const silent = f.submit('Встречаемся возле клуба в шесть.');
      await f.journaled(silent);
      expect(f.sends).toHaveLength(0);
      const id = f.submit(mention);
      await f.published(id);
      f.replay(id, peer);
      await f.storage.chats.update(f.scope, { enabled: false });
      const disabled = f.submit(mention);
      f.submit('Только в личке', 41, undefined, 41);
      await until(() => expect(f.sends.some((x) => x.peer_id === 41)).toBe(true));
      const messages = await f.storage.messages.list(f.scope, { limit: 100 });
      expect(messages.filter((row) => row.messageId === String(id))).toHaveLength(1);
      expect(messages.some((row) => row.messageId === String(disabled))).toBe(false);
      expect(f.sends.filter((x) => x.peer_id === peer)).toHaveLength(1);
      expect(shutdown).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
    expect(shutdown).toHaveBeenCalledTimes(1);
  } finally {
    shutdown.mockRestore();
  }
}, 15000);
