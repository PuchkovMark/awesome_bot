import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'node:querystring';
import { loadWebConfig } from '../../src/config/application';
import { openWebAuthStore } from '../../src/storage/web-auth-store';
import { createWebServer } from '../../src/web/server';

export function signedTestLaunch(now: number, overrides: Record<string, string> = {}) {
  const values: Record<string, string> = {
    vk_app_id: '42',
    vk_ts: String(Math.floor(now / 1000)),
    vk_user_id: '17',
    vk_access_token_settings: '',
    vk_ref: 'раздел + тест',
    ...overrides,
  };
  const sorted = Object.fromEntries(
    Object.keys(values)
      .sort()
      .map((key) => [key, values[key]]),
  );
  const sign = createHmac('sha256', 'test-only-secret')
    .update(stringify(sorted))
    .digest('base64url');
  return new URLSearchParams({ ...values, sign }).toString();
}

export async function webFixture(
  options: Parameters<typeof createWebServer>[2] = {},
  clock = options.clock ?? Date.now,
  runtime = { openWebAuthStore, createWebServer },
) {
  const dir = mkdtempSync(join(tmpdir(), 'awesome-web-test-'));
  const config = loadWebConfig({
    env: {
      BOT_OWNER_ID: 'vk:17',
      WEB_AUTH_DATABASE_PATH: join(dir, 'sessions.sqlite'),
      VK_MINI_APP_ID: '42',
      VK_MINI_APP_SECRET: 'test-only-secret',
      VK_ID_CLIENT_ID: '72',
    },
    readFile: () => '',
  });
  async function start() {
    const store = await runtime.openWebAuthStore(config.authPath, clock);
    const server = runtime.createWebServer(config, store, options);
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    } catch (error) {
      store.close();
      throw error;
    }
    return {
      store,
      base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      async stop() {
        await new Promise<void>((done) => {
          server.close(() => done());
        });
        store.close();
      },
    };
  }
  let running = await start();
  return {
    get store() {
      return running.store;
    },
    get base() {
      return running.base;
    },
    config,
    dir,
    async restart() {
      await running.stop();
      running = await start();
    },
    async close() {
      await running.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
