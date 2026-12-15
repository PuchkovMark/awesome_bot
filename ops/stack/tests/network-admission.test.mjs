import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { admission, checkMarker, readOnlyBind } from '../runtime/network-admission.mjs';

test('нужен один целый файл своей роли и текущей загрузки, без прав записи', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'admission-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const file = join(work, 'marker'),
    boot = randomUUID();
  const good = admission('project', 'pnk', 'gateway', boot);
  assert.throws(() => checkMarker(file, good));
  writeFileSync(file, good, { mode: 0o444 });
  chmodSync(file, 0o444);
  checkMarker(file, good);
  const variants = [
    admission('foreign', 'pnk', 'gateway', boot),
    admission('project', 'old', 'gateway', boot),
    admission('project', 'pnk', 'penek', boot),
    admission('project', 'pnk', 'gateway', randomUUID()),
    good.replace('"version":1', '"version":2'),
  ];
  for (const wrong of variants) assert.throws(() => checkMarker(file, wrong));
  symlinkSync(file, file + '.link');
  assert.throws(() => checkMarker(file + '.link', good));
  chmodSync(file, 0o644);
  assert.throws(() => checkMarker(file, good));
  writeFileSync(file, '{}');
  chmodSync(file, 0o444);
  assert.throws(() => checkMarker(file, good));
});
test('монтирование одного файла только для чтения', () => {
  const row = '330 40 0:12 /dir/file /run/stack-admission.json ro,nosuid - tmpfs tmpfs rw';
  assert.ok(readOnlyBind(row));
  for (const bad of [
    '',
    'dir',
    row + '\n' + row,
    row.replace(' ro,', ' rw,'),
    row.replace('json', 'js'),
  ])
    assert.ok(!readOnlyBind(bad));
});
test('вход всех ролей останавливается до чтения ключей, открытия БД и запуска команд', () => {
  const start = new URL('../runtime/start.mjs', import.meta.url);
  for (const role of ['penek', 'cabinet', 'gateway', 'openclaw']) {
    const result = spawnSync(process.execPath, [start.pathname, role, 'unreachable'], {
      encoding: 'utf8',
      env: {},
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /сетевую защиту Linux/);
    assert.doesNotMatch(result.stderr, /секрет|ENOENT|ключ|БД|настройки/);
  }
  execFileSync('bash', ['-n', new URL('../network/install.sh', import.meta.url).pathname]);
});
