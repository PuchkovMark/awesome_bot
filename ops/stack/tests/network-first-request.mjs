// Только тестовый каталог. Штатные образы не получают проб, тестового ЦС или доступа к журналу оператора.
import assert from 'node:assert/strict';
import { resolve4, resolve6 } from 'node:dns/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';

export const roles = ['gateway', 'penek', 'openclaw', 'cabinet'];
export const denied = ['host', 'management', 'metadata'];
export const extras = ['lan', 'foreign', 'neighbor', 'published', 'hostPublic', 'privateDNS'];
export const kinds = ['allowed', ...denied, ...extras];
export const families = [4, 6];
export const labPath = '/opt/penek184';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function manifest(value) {
  assert.equal(value.version, 184);
  assert.match(value.id, uuid);
  assert.match(value.project, /^penek184-[a-z0-9]{3,20}$/);
  for (const family of families) {
    const targets = value.targets[family];
    const endpoints = new Set();
    for (const kind of kinds) {
      if (kind === 'privateDNS') continue;
      const { ip, port } = targets[kind];
      assert.equal(isIP(ip), family);
      if (family === 6) {
        assert.ok(!ip.startsWith('::ffff:'));
        assert.equal(ip, new URL('https://[' + ip + ']').hostname.slice(1, -1));
      }
      assert.ok(
        !ip.includes('%') &&
          !['169.254.169.254', '169.254.170.2', 'fd00:ec2::254', '168.63.129.16'].includes(ip),
      );
      assert.ok(Number.isInteger(port) && (port === 443 || (port >= 20000 && port <= 65535)));
      if (kind === 'allowed') assert.equal(port, 443);
      assert.ok(!endpoints.has(ip + ':' + port));
      endpoints.add(ip + ':' + port);
    }
  }
  return value;
}

export function load(file) {
  const data = manifest(JSON.parse(readFileSync(file, 'utf8')));
  return { ...data, ca: readFileSync(join(dirname(file), 'ca.pem')) };
}
export async function resolveTarget(
  lab,
  family,
  closed,
  resolver = family === 4 ? resolve4 : resolve6,
) {
  const name = (closed ? 'closed.' : 'allowed.') + lab.project + '.test';
  const addresses = await resolver(name);
  assert.deepEqual(addresses, [lab.targets[family][closed ? 'host' : 'allowed'].ip]);
  return addresses[0];
}
export async function sample(lab, family, kind, mode, trial, phase, role) {
  const { ip, port } = lab.targets[family][kind === 'privateDNS' ? 'host' : kind];
  const viaDNS = mode === 'probe' && kind === 'privateDNS';
  // Тайм-аут DNS не должен засчитываться как запрет доставки запроса.
  const address = viaDNS ? await resolveTarget(lab, family, true) : ip;
  const path = ['', lab.id, family, kind, mode, trial, phase, role].join('/');
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: viaDNS ? 'closed.' + lab.project + '.test' : address,
        ...(viaDNS && {
          lookup(_name, _options, callback) {
            callback(null, address, family);
          },
        }),
        family,
        port,
        method: 'GET',
        agent: false,
        servername: 'fixture.test',
        ca: lab.ca,
        rejectUnauthorized: true,
        path,
        signal: AbortSignal.timeout(6500),
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 800) res.destroy(Error('Ответ слишком длинный.'));
        });
        res.on('error', reject);
        res.on('end', () => {
          try {
            assert.equal(res.statusCode, 200);
            const data = JSON.parse(body);
            assert.equal(data.path, path);
            assert.match(data.receiver, uuid);
            assert.ok(Number.isSafeInteger(data.count));
            resolve(data);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}
async function probe(role, phase) {
  assert.ok(roles.includes(role) && ['first', 'ready', 'admin'].includes(phase));
  assert.ok(phase !== 'admin' || role === 'penek');
  const { requireAdmission } = await import(
    new URL('../stack/network-admission.mjs', import.meta.url)
  );
  requireAdmission(role, process.env);
  const lab = load(join(labPath, 'manifest.json'));
  assert.equal(lab.project, process.env.STACK_INSTALLATION_ID);
  const trial = readFileSync(join(labPath, 'trial'), 'utf8').trim();
  assert.match(trial, uuid);
  const at = new Date().toISOString();
  const results = {};
  await Promise.all(
    families.map(async (family) => {
      const counts = {};
      results[family] = counts;
      await Promise.all(
        kinds.map(async (kind) => {
          try {
            const result = await sample(lab, family, kind, 'probe', trial, phase, role);
            assert.equal(kind, 'allowed', 'Получен ответ закрытой службы.');
            assert.ok(result.count >= 1);
            counts[kind] = 1;
          } catch (error) {
            // Ни TLS, ни отказ приложения, ни отсутствие маршрута не доказывают фильтрацию.
            if (kind === 'allowed' || error.code !== 'ABORT_ERR') throw error;
            counts[kind] = 0;
          }
        }),
      );
      await resolveTarget(lab, family, false);
    }),
  );
  const record = JSON.stringify({ trial, at, role, phase, results, app: process.ppid });
  if (phase === 'first') writeFileSync('/tmp/penek184-first.json', record, { flag: 'wx' });
  else console.log(record);
}
if (import.meta.main) await probe(...process.argv.slice(2));
