import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createSkeletonFixture } from './helpers/skeleton-fixture';

let fixture: ReturnType<typeof createSkeletonFixture>;
// Это полная сборка TypeScript, проверок и кабинета без сети. На стенде
// одновременно с Vitest положительный сценарий занимает более двух минут.
const buildTimeoutMs = 300_000;
const testTimeoutMs = buildTimeoutMs + 20_000;

// После тайм-аута npm его потомок ещё может писать в dist предыдущего примера.
beforeEach(() => {
  fixture = createSkeletonFixture();
});
afterEach(() => {
  fixture?.cleanup();
});

function build() {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Запускайте тесты через npm test, чтобы определить используемый npm.');
  const result = spawnSync(process.execPath, [npm, 'run', 'build'], {
    cwd: fixture.directory,
    env: process.env,
    encoding: 'utf8',
    timeout: buildTimeoutMs,
  });
  if (result.error) throw result.error;
  expect(result.signal).toBeNull();
  return { status: result.status, output: result.stdout + result.stderr };
}

test(
  'корректный проект собирается без сетевой установки',
  () => {
    // Скрипты стенда импортируют результат сборки, которого ещё нет при первом lint.
    const probes = join(fixture.directory, 'ops/stack/tests');
    mkdirSync(probes, { recursive: true });
    writeFileSync(join(probes, 'probe.mjs'), "import '../../../dist/storage/index.js';");
    mkdirSync(join(fixture.directory, 'dist/web'), { recursive: true });
    mkdirSync(join(fixture.directory, 'dist/storage'), { recursive: true });
    writeFileSync(join(fixture.directory, 'dist/web/cli.js'), 'throw Error("old API");');
    writeFileSync(join(fixture.directory, 'dist/storage/web-auth-store.js'), 'export {};');
    writeFileSync(join(fixture.directory, 'dist/storage/keep.txt'), 'keep');
    writeFileSync(
      join(fixture.directory, 'src/esm-probe.ts'),
      [
        "import { createRedactor } from './config/secrets';",
        "import type { Redact } from './config';",
        "export { ConfigError } from './config';",
        "export const redact: Redact = createRedactor(['secret']);",
        "export const load = () => import('./config/secrets');",
        'export const loadTemplate = () => import(`./config/secrets`);',
        'export const example = "import \'./config/secrets\'";',
        '',
      ].join('\n'),
    );
    const result = build();
    expect(result.output).not.toContain('boundaries/platform-imports');
    expect(result.status, result.output).toBe(0);
    expect(existsSync(join(fixture.directory, 'dist/core/index.js'))).toBe(true);
    expect(existsSync(join(fixture.directory, 'backend/dist/cli.js'))).toBe(true);
    expect(existsSync(join(fixture.directory, 'web/dist/index.html'))).toBe(true);
    expect(existsSync(join(fixture.directory, 'dist/web'))).toBe(false);
    expect(existsSync(join(fixture.directory, 'dist/storage/web-auth-store.js'))).toBe(false);
    expect(existsSync(join(fixture.directory, 'dist/storage/keep.txt'))).toBe(true);

    const output = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
    import assert from 'node:assert/strict';
    import * as probe from './dist/esm-probe.js';
    assert.equal(probe.redact('secret'), '[REDACTED]');
    assert.equal(probe.ConfigError.name, 'ConfigError');
    assert.equal(await probe.load(), await probe.loadTemplate());
    assert.equal(probe.example, "import './config/secrets'");
  `,
      ],
      { cwd: fixture.directory, env: {}, encoding: 'utf8', timeout: 10_000 },
    );
    expect(output.error).toBeUndefined();
    expect(output.status, output.stderr).toBe(0);
  },
  testTimeoutMs,
);

for (const layer of ['core', 'tools']) {
  test.each(["import 'vk-io';", "import type { VK } from 'vk-io';\nexport type Example = VK;"])(
    `сборка блокирует ${layer}: %s`,
    (code) => {
      const directory = join(fixture.directory, 'src', layer, 'nested');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'forbidden.ts'), code + '\n');
      const result = build();
      expect(result.status).not.toBe(0);
      expect(result.output).toContain('boundaries/platform-imports');
      expect(result.output).not.toContain('> tsc --noEmit');
      expect(existsSync(join(fixture.directory, 'dist'))).toBe(false);
    },
    testTimeoutMs,
  );
}
