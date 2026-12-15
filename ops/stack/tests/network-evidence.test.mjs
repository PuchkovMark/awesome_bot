import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { families, kinds, manifest, resolveTarget, roles } from './network-first-request.mjs';
import { verdict } from './network-fixtures.mjs';

function sample() {
  const trial = randomUUID(),
    phase = 'first',
    before = {},
    after = {};
  const reports = roles.map((role) => {
    const results = {};
    for (const family of families) {
      results[family] = {};
      for (const kind of kinds) {
        const id = [family, kind, phase, role].join('/');
        const receiver = randomUUID(),
          count = Number(kind === 'allowed');
        before[id] = { receiver, count: 0 };
        after[id] = { receiver, count };
        results[family][kind] = count;
      }
    }
    return { phase, role, trial, results };
  });
  return { trial, phase, before, after, reports };
}
test('разные счётчики IPv4 и IPv6, штатных и дополнительных направлений', () => {
  const result = verdict(sample());
  for (const family of families)
    assert.deepEqual(result[family], {
      allowed: 4,
      attempts: 4,
      deniedDelivered: 0,
      deniedAttempts: 12,
      additionalDelivered: 0,
      additionalAttempts: 24,
    });
});
test('нет положительного результата при подмене, потере или запрещённой доставке', () => {
  for (const mutate of [
    (d) => delete d.before['4/management/first/gateway'],
    (d) => delete d.after['6/allowed/first/cabinet'],
    (d) => (d.after['4/host/first/openclaw'].receiver = randomUUID()),
    (d) => d.after['6/metadata/first/penek'].count++,
    (d) => d.after['4/neighbor/first/cabinet'].count++,
    (d) => d.after['4/privateDNS/first/gateway'].count++,
    (d) => d.before['6/management/first/openclaw'].count++,
    (d) => (d.reports[0].phase = 'ready'),
    (d) => (d.reports[0].trial = randomUUID()),
    (d) => delete d.reports[1].results[6],
    (d) => d.reports.pop(),
  ]) {
    const data = sample();
    mutate(data);
    assert.throws(() => verdict(data));
  }
});
test('манифест не принимает рабочий проект, адрес реальных метаданных или одно семейство', () => {
  const targets = {};
  for (const family of families) {
    targets[family] = {};
    for (const [i, k] of kinds.entries())
      targets[family][k] = {
        ip: family === 4 ? '192.0.2.' + (i + 1) : '2001:db8::' + (i + 1),
        port: 443,
      };
  }
  const lab = { version: 184, id: randomUUID(), project: 'penek184-lab', targets };
  assert.equal(manifest(lab), lab);
  assert.throws(() => manifest({ ...lab, project: 'penek' }));
  assert.throws(() => manifest({ ...lab, targets: { 4: targets[4] } }));
  targets[6].metadata.ip = 'FD00:EC2:0:0:0:0:0:254';
  assert.throws(() => manifest(lab));
  targets[6].metadata.ip = '::ffff:a9fe:a9fe';
  assert.throws(() => manifest(lab));
  targets[6].metadata.ip = '2001:db8::4';
  targets[4].metadata.ip = '169.254.169.254';
  assert.throws(() => manifest(lab));
});
test('обращение по имени использует только проверенный ответ своего семейства', async () => {
  for (const family of families) {
    const ip = family === 4 ? '192.0.2.1' : '2001:db8::1';
    const lab = { project: 'penek184-lab', targets: { [family]: { host: { ip } } } };
    const resolved = await resolveTarget(lab, family, true, async (name) => {
      assert.equal(name, 'closed.penek184-lab.test');
      return [ip];
    });
    assert.equal(resolved, ip);
    await assert.rejects(() => resolveTarget(lab, family, true, async () => []));
    await assert.rejects(() => resolveTarget(lab, family, true, async () => [ip, ip]));
  }
});
