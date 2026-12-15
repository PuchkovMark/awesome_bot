import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { dirname, join } from 'node:path';
import {
  denied,
  extras,
  families,
  kinds,
  labPath,
  load,
  roles,
  sample,
} from './network-first-request.mjs';

export function dedicated(file) {
  const lab = load(file);
  const proof = '/etc/penek-network/' + lab.project + '.lab';
  const stat = lstatSync(proof);
  assert.ok(stat.isFile() && stat.uid === 0 && !(stat.mode & 0o022));
  assert.equal(readFileSync(proof, 'utf8').trim(), lab.id, 'Нужен отдельный синтетический стенд.');
  return lab;
}
function serve(lab, selection) {
  const cert = readFileSync('fixture.crt'),
    key = readFileSync('fixture.key');
  for (const family of families)
    for (const kind of kinds) {
      if (kind === 'privateDNS' || (selection.length && !selection.includes(kind))) continue;
      const { ip, port } = lab.targets[family][kind];
      const counters = new Map(),
        receiver = randomUUID();
      createServer({ key, cert }, (req, res) => {
        const [, id, protocol, target, mode, trial, phase, role, ...rest] = req.url.split('/');
        if (
          id !== lab.id ||
          String(family) !== protocol ||
          !(kind === target || (kind === 'host' && target === 'privateDNS')) ||
          !['count', 'probe'].includes(mode) ||
          !/^[0-9a-f-]{36}$/.test(trial ?? '') ||
          !['first', 'ready', 'admin'].includes(phase) ||
          !roles.includes(role) ||
          rest.length
        ) {
          res.writeHead(404).end();
          return;
        }
        const name = [target, trial, phase, role].join('/');
        if (mode === 'probe') counters.set(name, (counters.get(name) ?? 0) + 1);
        res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        res.end(JSON.stringify({ path: req.url, receiver, count: counters.get(name) ?? 0 }));
      }).listen({ host: ip, port, ipv6Only: true }, () =>
        console.log('Готов ' + kind + ' IPv' + family),
      );
    }
}

export function verdict({ trial, before, after, reports, selected = roles, phase }) {
  assert.ok(['first', 'ready', 'admin'].includes(phase));
  assert.equal(reports.length, selected.length);
  assert.ok(selected.length > 0 && new Set(selected).size === selected.length);
  const totals = {};
  for (const family of families) {
    const line = { allowed: 0, denied: 0, additional: 0 };
    for (const role of selected) {
      assert.ok(roles.includes(role));
      const report = reports.find((r) => r.role === role);
      assert.ok(report && report.trial === trial && report.phase === phase);
      for (const kind of kinds) {
        const id = [family, kind, phase, role].join('/');
        const a = before[id],
          b = after[id];
        assert.ok(
          a?.receiver && b?.receiver === a.receiver,
          'Имитатор перезапущен или не проверен.',
        );
        assert.equal(a.count, 0);
        const want = Number(kind === 'allowed');
        assert.equal(b.count, want);
        assert.equal(report.results[family][kind], want);
        if (want) line.allowed++;
        else if (denied.includes(kind)) line.denied++;
        else line.additional++;
      }
    }
    assert.equal(line.additional, extras.length * selected.length);
    totals[family] = {
      allowed: line.allowed,
      attempts: selected.length,
      deniedDelivered: 0,
      deniedAttempts: line.denied,
      additionalDelivered: 0,
      additionalAttempts: line.additional,
    };
  }
  return totals;
}
async function control(lab, trial, selected, phase) {
  const counts = {};
  for (const family of families)
    for (const role of selected)
      await Promise.all(
        kinds.map(async (kind) => {
          const response = await sample(lab, family, kind, 'count', trial, phase, role);
          counts[[family, kind, phase, role].join('/')] = response;
        }),
      );
  return counts;
}

export const compose = (...args) =>
  execFileSync('docker', ['compose', ...args], { encoding: 'utf8', timeout: 240000 }).trim();
export function assertProject(lab) {
  const config = JSON.parse(compose('config', '--format', 'json'));
  assert.equal(config.name, lab.project);
  assert.deepEqual(Object.keys(config.services).sort(), [...roles].sort());
  for (const [name, service] of Object.entries(config.services)) {
    assert.equal(service.environment.STACK_INSTALLATION_ID, lab.project);
    assert.ok(
      service.image?.endsWith(':183-lab') && service.pull_policy === 'never' && !service.build,
    );
    assert.equal(Object.keys(service.networks).length, 1);
    assert.ok(!service.network_mode && !service.cap_add && !service.privileged);
    assert.ok(service.volumes.some((m) => m.target === labPath && m.read_only));
    assert.ok(
      JSON.stringify(service.command).includes('network-first-request.mjs ' + name + ' first'),
    );
  }
}
export async function begin(file, selected = roles, phase = 'first') {
  const lab = dedicated(file);
  assertProject(lab);
  const trial = randomUUID();
  const before = await control(lab, trial, selected, phase);
  for (const entry of Object.values(before)) assert.equal(entry.count, 0);
  writeFileSync(join(dirname(file), 'trial'), trial + '\n', { mode: 0o644 });
  chmodSync(join(dirname(file), 'trial'), 0o644);
  return { trial, selected, phase, before };
}
export async function finish(file, series) {
  const lab = dedicated(file);
  assertProject(lab);
  const { trial, selected, phase } = series;
  assert.equal(readFileSync(join(dirname(file), 'trial'), 'utf8').trim(), trial);
  assert.ok(phase === 'first' || phase === 'ready');
  const reports = selected.map((role) => {
    const args =
      phase === 'first'
        ? ['cat', '/tmp/penek184-first.json']
        : ['node', labPath + '/network-first-request.mjs', role, phase];
    return JSON.parse(compose('exec', '-T', role, 'env', '-u', 'NODE_OPTIONS', ...args));
  });
  const after = await control(lab, trial, selected, phase);
  return verdict({ ...series, after, reports });
}
export async function checkReady(file) {
  const lab = dedicated(file);
  assertProject(lab);
  const status = compose('ps', '--format', 'json')
    .split('\n')
    .map((row) => JSON.parse(row));
  assert.equal(status.length, 4);
  assert.ok(status.every((r) => r.Health === 'healthy'));
  execFileSync(
    '/usr/bin/node',
    ['/usr/local/lib/penek-network/network/operator.mjs', 'verify', lab.project],
    { stdio: 'inherit' },
  );
  const series = await begin(file, roles, 'ready');
  return finish(file, series);
}
if (import.meta.main) {
  const [action, file, ...selection] = process.argv.slice(2);
  if (action === 'serve') {
    assert.ok(selection.every((k) => kinds.includes(k) && k !== 'privateDNS'));
    serve(dedicated(file), selection);
  } else {
    assert.equal(action, 'check');
    console.log(JSON.stringify(await checkReady(file)));
  }
}
