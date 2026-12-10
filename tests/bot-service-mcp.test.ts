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
    expect(defs.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'status',
        'list_chats',
        'chat_usage',
        'owner_notices',
        'restart',
        'force_restart',
        'paused_chats',
        'usage_overview',
        'explain_reply',
      ]),
    );
    expect(defs.find((t) => t.name === 'explain_reply')?.annotations?.readOnlyHint).toBe(true);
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
    expect(value.mcp.servers.vkbot.toolFilter.include).toContain('usage_overview');
    expect(value.tools.deny).toEqual(original.tools.deny);
    expect(value.tools.allow).toContain('vkbot__usage_overview');
    expect(value.tools.allow).not.toContain('vkbot__force_restart');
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

test('обновление настроек 117 уважает отредактированный список и запрет нового инструмента', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'openclaw.json');
  const manifest = join(files.directory, '.awesome-bot-service.json');
  const old = ['status', 'list_chats', 'chat_usage', 'owner_notices', 'restart', 'force_restart'];
  const config = (on: boolean) =>
    execFileSync(process.execPath, [script('configure')], {
      env: { ...process.env, OPENCLAW_CONFIG_PATH: path, AWESOME_BOT_SERVICE: on ? '1' : '0' },
    });
  try {
    for (const custom of [false, true]) {
      const include = custom ? old.slice(0, 3) : old;
      await writeFile(
        path,
        JSON.stringify({
          mcp: {
            servers: {
              vkbot: {
                transport: 'stdio',
                command: 'node',
                args: ['/app/awesome-bot-mcp/server.mjs'],
                requestTimeoutMs: 100000,
                toolFilter: { include },
              },
              other: { command: 'custom' },
            },
          },
          tools: { allow: include.map((n) => 'vkbot__' + n), deny: ['vkbot__explain_reply'] },
        }),
      );
      await writeFile(
        manifest,
        JSON.stringify({
          ownServer: true,
          added: old.map((n) => 'vkbot__' + n),
          applied: true,
          hadMcp: true,
          hadServers: true,
        }),
      );
      config(true);
      const value = JSON.parse(await readFile(path, 'utf8'));
      expect(value.mcp.servers.vkbot.toolFilter.include.includes('usage_overview')).toBe(!custom);
      expect(value.tools.allow.includes('vkbot__usage_overview')).toBe(!custom);
      expect(value.tools.allow).not.toContain('vkbot__explain_reply');
      config(false);
      expect(JSON.parse(await readFile(path, 'utf8')).mcp.servers.other).toEqual({
        command: 'custom',
      });
    }
  } finally {
    files.cleanup();
  }
});

test('прерванная установка 117 достраивается до действующего каталога с учётом исключений', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'openclaw.json'),
    manifest = join(files.directory, '.awesome-bot-service.json');
  const legacy = [
    'status',
    'list_chats',
    'chat_usage',
    'owner_notices',
    'restart',
    'force_restart',
  ];
  const apply = (on: boolean) =>
    execFileSync(process.execPath, [script('configure')], {
      env: { ...process.env, OPENCLAW_CONFIG_PATH: path, AWESOME_BOT_SERVICE: on ? '1' : '0' },
    });
  try {
    const original = {
      mcp: { servers: { neighbor: { command: 'other' } } },
      tools: { allow: ['read'], deny: ['vkbot__personal_export'] },
    };
    await writeFile(path, JSON.stringify(original));
    await writeFile(
      manifest,
      JSON.stringify({
        ownServer: true,
        added: legacy.map((n) => 'vkbot__' + n),
        applied: false,
        hadMcp: true,
        hadServers: true,
      }),
    );
    apply(true);
    const updated = JSON.parse(await readFile(path, 'utf8'));
    expect(updated.tools.allow).toContain('vkbot__prepare_history_clear');
    expect(updated.tools.allow).not.toContain('vkbot__personal_export');
    expect(updated.mcp.servers.vkbot.toolFilter.include).toContain('prepare_history_clear');
    apply(false);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(original);
  } finally {
    files.cleanup();
  }
});

test('отключение между записью расширения и закрытием манифеста возвращает исходную конфигурацию', async () => {
  const files = storageFixture(),
    path = join(files.directory, 'openclaw.json');
  const legacy = [
    'status',
    'list_chats',
    'chat_usage',
    'owner_notices',
    'restart',
    'force_restart',
  ];
  try {
    const add = ['prepare_history_clear'].map((n) => 'vkbot__' + n);
    const original = {
      mcp: { servers: { neighbor: { command: 'custom' } } },
      tools: { allow: ['read'], deny: ['vkbot__personal_export'] },
    };
    await writeFile(
      path,
      JSON.stringify({
        mcp: {
          servers: {
            ...original.mcp.servers,
            vkbot: {
              transport: 'stdio',
              command: 'node',
              args: ['/app/awesome-bot-mcp/server.mjs'],
              requestTimeoutMs: 100000,
              toolFilter: { include: [...legacy, 'prepare_history_clear'] },
            },
          },
        },
        tools: {
          allow: ['read', ...legacy.map((n) => 'vkbot__' + n), ...add],
          deny: original.tools.deny,
        },
      }),
    );
    await writeFile(
      join(files.directory, '.awesome-bot-service.json'),
      JSON.stringify({
        ownServer: true,
        added: legacy.map((n) => 'vkbot__' + n),
        known: legacy,
        managedInclude: legacy,
        applied: false,
        hadMcp: true,
        hadServers: true,
        pending: {
          expand: true,
          create: false,
          previous: legacy,
          includes: ['prepare_history_clear'],
          add,
        },
      }),
    );
    execFileSync(process.execPath, [script('configure')], {
      env: { ...process.env, OPENCLAW_CONFIG_PATH: path, AWESOME_BOT_SERVICE: '0' },
    });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(original);
  } finally {
    files.cleanup();
  }
});
