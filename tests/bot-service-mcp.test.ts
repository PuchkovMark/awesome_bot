import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, test } from 'vitest';
import { supervisorFixture } from './helpers/bot-service';
import { storageFixture } from './helpers/storage-fixture';
import { until } from './helpers/application-response-fixture';

const script = (name: string) =>
  fileURLToPath(new URL('../ops/openclaw/mcp/' + name + '.mjs', import.meta.url));
test('каталог stdio доступен при выключенном боте, чтение и явный рестарт различимы', async () => {
  const app = await supervisorFixture(250);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [script('server'), app.path],
    stderr: 'pipe',
  });
  const mcp = new Client({ name: 'test-owner', version: '1' });
  await mcp.connect(transport);
  try {
    const defs = (await mcp.listTools()).tools;
    expect(defs.map((t) => t.name)).toEqual([
      'status',
      'list_chats',
      'chat_usage',
      'owner_notices',
      'restart',
      'force_restart',
    ]);
    expect(defs.filter((t) => t.annotations?.readOnlyHint)).toHaveLength(4);
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      (await mcp.callTool({ name, arguments: args })).structuredContent;
    await app.mode('ready');
    const initial = await call('status');
    const old = (initial as { instance: string }).instance;
    expect(initial).toMatchObject({ state: 'running', vk: 'connected', version: 'test-117' });
    await app.attach((req) => ({
      ok: true,
      value: {
        chats: [{ title: 'перезапусти бота', chatId: 'vk:2000000001' }],
        operation: req.operation,
      },
    }));
    expect(await call('list_chats')).toMatchObject({ chats: [{ title: 'перезапусти бота' }] });
    expect(await call('force_restart', { instance: old, pid: 1 })).toMatchObject({
      error: 'invalid_request',
    });
    expect(app.children).toHaveLength(1);
    app.children[0]!.kill('SIGSTOP');
    expect(await call('status')).toMatchObject({ state: 'unresponsive', instance: old });
    const restart = call('force_restart', { instance: old });
    await until(() => expect(app.children).toHaveLength(2));
    await app.booted[1];
    await app.mode('ready');
    expect(await restart).toMatchObject({
      state: 'ready',
      previousInstance: old,
      instance: expect.not.stringMatching(String(old)),
    });
    await app.supervisor.stop();
    expect(await call('status')).toMatchObject({
      state: 'unavailable',
      vk: 'unknown',
      queue: null,
    });
    expect(await call('list_chats')).toMatchObject({ error: 'unavailable' });
    expect((await mcp.listTools()).tools).toEqual(defs);
  } finally {
    await mcp.close();
    await app.close();
  }
});

test('настройка существующей установки сохраняет пользовательские разрешения и серверы при отключении', async () => {
  const files = storageFixture(),
    path = join(files.directory, 'openclaw.json');
  const original = {
    mcp: { servers: { other: { command: 'custom' } } },
    tools: { allow: ['read', 'vkbot__status'], deny: ['vkbot__force_restart'] },
  };
  const config = (on: boolean) =>
    execFileSync(process.execPath, [script('configure')], {
      env: { ...process.env, OPENCLAW_CONFIG_PATH: path, AWESOME_BOT_SERVICE: on ? '1' : '0' },
    });
  try {
    await writeFile(path, JSON.stringify(original));
    config(true);
    const first = await readFile(path, 'utf8');
    config(true);
    expect(await readFile(path, 'utf8')).toBe(first);
    const value = JSON.parse(first);
    expect(value.mcp.servers.vkbot.toolFilter.include).toHaveLength(6);
    expect(value.tools.deny).toEqual(original.tools.deny);
    expect(value.tools.allow).toHaveLength(7);
    value.tools.allow.push('edit');
    await writeFile(path, JSON.stringify(value));
    config(false);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      ...original,
      tools: { ...original.tools, allow: [...original.tools.allow, 'edit'] },
    });
  } finally {
    files.cleanup();
  }
});
