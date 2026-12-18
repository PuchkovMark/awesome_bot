import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { loadCabinetSite } from '../backend/src/site';
import { webFixture } from './helpers/web-cabinet';

test('один сервер отдаёт страницы входа, файлы их сборки и отдельные ответы API', async () => {
  const f = await webFixture({ site: loadCabinetSite(resolve('web/dist')) });
  try {
    const homepage = await fetch(f.base);
    expect(homepage.status).toBe(200);
    expect(homepage.headers.get('content-type')).toContain('text/html');
    const html = await homepage.text();
    expect(html).toContain('<title>Пенёк · Кабинет бесед</title>');
    for (const path of ['/auth/return?code=test', '/mini?vk_app_id=42']) {
      const page = await fetch(f.base + path);
      expect(page.headers.get('referrer-policy')).toBe('no-referrer');
      expect(await page.text()).toBe(html);
    }
    const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]!);
    for (const [extension, type] of [
      ['.js', 'text/javascript'],
      ['.css', 'text/css'],
    ] as const) {
      const url = urls.find((path) => path.endsWith(extension));
      expect(url).toBeDefined();
      const asset = await fetch(f.base + url);
      expect(asset.status).toBe(200);
      expect(asset.headers.get('content-type')).toContain(type);
      expect((await asset.text()).length).toBeGreaterThan(0);
    }
    const head = await fetch(f.base, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    for (const path of ['/api', '/api/missing', '/assets/missing.js']) {
      const missing = await fetch(f.base + path);
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: 'not_found' });
    }
    const owner = await fetch(f.base + '/api/owner');
    expect(owner.status).toBe(401);
    expect(await owner.json()).toEqual({ error: 'sign_in_required' });
  } finally {
    await f.close();
  }
});

test('контейнерный запуск проверяет путь к базе до создания нового файла сессий', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cabinet-path-'));
  try {
    const authPath = join(dir, 'outside.sqlite');
    const run = promisify(execFile)(
      process.execPath,
      [resolve('backend/dist/cli.js'), '--serve-site'],
      {
        cwd: dir,
        env: {
          BOT_OWNER_ID: 'vk:17',
          CABINET_DATA_DIR: join(dir, 'sessions'),
          WEB_AUTH_DATABASE_PATH: authPath,
        },
        timeout: 5000,
      },
    );
    await expect(run).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining('WEB_AUTH_DATABASE_PATH'),
    });
    expect(existsSync(authPath)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
