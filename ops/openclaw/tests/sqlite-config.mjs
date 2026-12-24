import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
for (const flags of [[], ['--bot'], ['--bot', '--private']]) {
  test('SQLite в чистом каталоге ' + flags.join(' '), (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-sqlite-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const install = () =>
      execFileSync(
        process.execPath,
        ['ops/openclaw/prepare-config.mjs', join(dir, 'sqlite'), '--fresh', ...flags],
        { stdio: 'pipe' },
      );
    install();
    assert.throws(install);
    const read = (name) =>
      JSON.parse(readFileSync(join(dir, 'sqlite', name, 'openclaw.json'), 'utf8'));
    const cfg = read('live');
    assert.deepEqual(cfg, read('state'));
    assert.deepEqual(cfg.database, { engine: 'sqlite' });
    assert.equal(!!cfg.mcp?.servers?.ownerwork, false);
    assert.equal(
      cfg.tools.allow.some((t) => t.startsWith('ownerwork__')),
      false,
    );
    assert.equal(
      cfg.tools.allow.filter((t) => t.startsWith('vkbot__')).length,
      flags.length ? 37 : 0,
    );
    assert.ok(!cfg.tools.allow.includes("vkbot__update_notice"));
    assert.equal(cfg.plugins.allow.includes('awesome-vk-private'), flags.includes('--private'));
  });
}
