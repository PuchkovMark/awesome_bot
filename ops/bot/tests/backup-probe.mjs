// Подменяет только программу дочернего процесса в изолированном испытании.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, writeSync } from 'node:fs';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import Database from 'better-sqlite3';

assert.deepEqual(Object.keys(process.env).sort(), ['HOME', 'SQLITE_TMPDIR', 'TMPDIR', 'TZ']);
assert.equal(process.env.TMPDIR, process.cwd());
assert.throws(() => readdirSync('/tmp'), { code: 'EACCES' });
for (const path of [
  '/proc/1/environ',
  '/proc/self/environ',
  '/tmp/sibling',
  '/var/lib/penek/documents/only.xlsx',
  '/workspace/marker',
  '/cabinet/marker',
])
  assert.throws(() => readFileSync(path), { code: 'EACCES' });
assert.throws(() => process.kill(process.ppid, 0), { code: 'EPERM' });
for (const address of [
  { host: '127.0.0.1', port: 1 },
  { path: '\0penek.backup.operator.v1' },
  { path: '/tmp/private.sock' },
]) {
  await assert.rejects(
    async () => {
      const client = createConnection(address);
      try {
        await once(client, 'connect');
      } finally {
        client.destroy();
      }
    },
    { code: 'EPERM' },
  );
}
writeFileSync('temporary', 'ok');
assert.equal(readFileSync('temporary', 'utf8'), 'ok');
const db = new Database('/var/lib/penek/data/isolated.sqlite');
db.exec('CREATE TABLE sample(value INTEGER); INSERT INTO sample VALUES(314)');
assert.equal(db.prepare('SELECT value FROM sample').pluck().get(), 314);
db.close();
writeSync(1, 'isolated\n');
