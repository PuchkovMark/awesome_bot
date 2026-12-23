import { spawnSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createSkeletonFixture } from './helpers/skeleton-fixture';

let fixture: ReturnType<typeof createSkeletonFixture>;
const handlers = ['chat-pins', 'chat-polls', 'reply-actions', 'reply-cards'].map(
  (name) => 'core/message-router/' + name + '.js',
);
const storageEntries = ['storage/chats.js', 'storage/connection-recovery.js'];

beforeAll(() => {
  fixture = createSkeletonFixture();
  // Тот же выпуск ESM, ограниченный входами этой проверки и их зависимостями.
  const config = join(fixture.directory, 'tsconfig.build.json');
  renameSync(config, join(fixture.directory, 'tsconfig.base-build.json'));
  writeFileSync(
    config,
    JSON.stringify({
      extends: './tsconfig.base-build.json',
      include: [...handlers, ...storageEntries].map(
        (path) => 'src/' + path.replace(/\.js$/, '.ts'),
      ),
    }),
  );
  const build = spawnSync(process.execPath, ['scripts/build-esm.mjs'], {
    cwd: fixture.directory,
    env: {},
    encoding: 'utf8',
    timeout: 120_000,
  });
  expect(build.error).toBeUndefined();
  expect(build.status, build.stderr).toBe(0);
}, 130_000);

afterAll(() => fixture?.cleanup());

// Каждый импорт изолирован от кэша предыдущих проверок. В вывод попадают
// только реально загруженные модули из временной сборки.
function loaded(entry: string) {
  const probe = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import { registerHooks } from 'node:module';
        const root = new URL('./dist/', import.meta.url).href;
        registerHooks({
          load(url, context, next) {
            if (url.startsWith(root)) console.log(url.slice(root.length));
            return next(url, context);
          },
        });
        await import(root + process.argv[1]);
      `,
      entry,
    ],
    { cwd: fixture.directory, env: {}, encoding: 'utf8', timeout: 10_000 },
  );
  expect(probe.error).toBeUndefined();
  expect(probe.status, probe.stderr).toBe(0);
  const modules = new Set(probe.stdout.trim().split('\n'));
  expect(modules.has(entry)).toBe(true);
  return modules;
}

test.each(handlers)('импорт %s не загружает диспетчер и соседние действия', (entry) => {
  const modules = loaded(entry);
  expect(modules).not.toContain('core/message-router/choice-actions.js');
  expect(handlers.filter((path) => modules.has(path))).toEqual([entry]);
});

test('хранилище чатов загружается без восстановления и управления подключениями', () => {
  const modules = loaded('storage/chats.js');
  expect(modules).not.toContain('storage/connection-recovery.js');
  expect(modules).not.toContain('storage/lifecycle-store.js');
});

test('восстановление подключений не возвращается к управлению ими через хранилище', () => {
  expect(loaded('storage/connection-recovery.js')).not.toContain('storage/lifecycle-store.js');
});
