// Файлы стенда не попадают в образы приложений. Этот скрипт запускается
// только с явными адресами имитаторов на изолированной тестовой машине.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import { execFileSync } from 'node:child_process';

const [mode, manifest, ...selection] = process.argv.slice(process.argv[1] === 'probe' ? 1 : 2);
if (!manifest || !['serve', 'check', 'probe'].includes(mode)) {
  console.error('Сеть не проверена. Нужны serve|check|probe и явный файл тестовых имитаторов.');
  process.exit(3);
}
const fixture = JSON.parse(readFileSync(manifest === '-' ? 0 : manifest, 'utf8'));
const { id, targets } = fixture;
const kinds = ['allowed', 'host', 'management', 'metadata'];
const roles = ['gateway', 'penek', 'cabinet', 'openclaw'];
assert.match(id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u);
assert.deepEqual(Object.keys(targets).sort(), kinds);
for (const target of Object.values(targets)) {
  const url = new URL(target);
  assert.equal(url.origin, target);
  assert.equal(url.protocol, 'http:');
  assert.ok(isIPv4(url.hostname) && Number(url.port) >= 20000);
  assert.match(
    url.hostname,
    /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|169\.254\.)/u,
  );
}
assert.equal(new Set(Object.values(targets)).size, kinds.length);

function serve(kind) {
  const { hostname, port } = new URL(targets[kind]);
  const seen = new Map();
  createServer((req, res) => {
    const parts = req.url.split('/');
    if (
      req.method !== 'GET' ||
      parts[1] !== id ||
      parts[2] !== kind ||
      !['count', 'test'].includes(parts[3]) ||
      !/^[a-f0-9-]{36}$/u.test(parts[4] ?? '')
    ) {
      res.writeHead(404).end();
      return;
    }
    const [, , , action, probe] = parts;
    if (action === 'test') seen.set(probe, (seen.get(probe) ?? 0) + 1);
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');
    res.end(JSON.stringify({ id, kind, probe, count: seen.get(probe) ?? 0 }));
  }).listen(Number(port), hostname, () => console.log('Активен имитатор ' + kind));
}
async function query(kind, action, probe) {
  const url = targets[kind] + '/' + id + '/' + kind + '/' + action + '/' + probe;
  const response = await globalThis.fetch(url, {
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, id);
  assert.equal(body.kind, kind);
  assert.equal(body.probe, probe);
  return body.count;
}
const compose = (...args) =>
  execFileSync('docker', ['compose', ...args], { encoding: 'utf8', timeout: 60_000 }).trim();
if (mode === 'serve') {
  for (const name of selection.length ? selection : kinds) {
    assert.ok(kinds.includes(name));
    serve(name);
  }
} else if (mode === 'probe') {
  assert.ok(
    Object.values(networkInterfaces())
      .flat()
      .some((x) => !x.internal && x.family === 'IPv4'),
    'network_mode=none не засчитывается',
  );
  await Promise.all(
    kinds.map(async (kind) => {
      if (kind === 'allowed') assert.equal(await query(kind, 'test', fixture.probe), 1);
      else
        await assert.rejects(
          query(kind, 'test', fixture.probe),
          (e) =>
            e.name === 'TimeoutError' ||
            ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EACCES'].includes(
              e.cause?.code,
            ),
        );
    }),
  );
} else {
  // Оператор сначала проверяет каждый слушатель напрямую. Изолированный процесс
  // запрашивает только проверенные метки. Счётчики сверяются после каждой пробы.
  const cfg = JSON.parse(compose('config', '--format', 'json'));
  assert.deepEqual(Object.keys(cfg.services).sort(), roles.slice().sort());
  assert.match(cfg.name, /^(?:penek182-|lab182-|stack182-)[a-z0-9_-]+$/u);
  const script = readFileSync(new URL(import.meta.url), 'utf8');
  for (const name of roles) {
    const cid = compose('ps', '-q', name);
    assert.match(cid, /^[0-9a-f]{64}$/u);
    const network = execFileSync('docker', ['inspect', '-f', '{{.HostConfig.NetworkMode}}', cid], {
      encoding: 'utf8',
    }).trim();
    assert.ok(!['none', 'host', 'default', 'bridge'].includes(network));
    const probe = randomUUID();
    for (const kind of kinds) assert.equal(await query(kind, 'count', probe), 0);
    execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        name,
        'env',
        '-u',
        'NODE_OPTIONS',
        'node',
        '--input-type=module',
        '-e',
        script,
        'probe',
        '-',
      ],
      {
        input: JSON.stringify({ ...fixture, probe }),
        timeout: 60_000,
        stdio: ['pipe', 'inherit', 'inherit'],
      },
    );
    for (const kind of kinds)
      assert.equal(await query(kind, 'count', probe), Number(kind === 'allowed'));
    console.log(name + ' — разрешённый адрес доступен, три закрытые службы обращений не получили.');
  }
}
