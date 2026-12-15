import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { bridge, checkCompose, driverName, key } from '../network/installation.mjs';
import { dedicated, assertProject, compose } from './network-fixtures.mjs';
import { labPath, roles } from './network-first-request.mjs';

const commands = {
  gateway: ['node', 'dist/gateway/cli.js', 'start'],
  penek: ['node', 'dist/app/bot-supervisor.js', 'start'],
  cabinet: ['node', 'cabinet-api/cli.js', '--serve-site'],
};
export function build(lab, source, offline, work) {
  assert.match(lab.prefix, /^lab[a-z0-9]{1,7}$/);
  assert.equal(source.name, lab.project);
  assert.equal(offline.name, lab.project);
  const model = structuredClone(offline);
  model.networks = structuredClone(source.networks);
  for (const role of roles) {
    const svc = model.services[role];
    assert.equal(svc.network_mode, 'none');
    delete svc.network_mode;
    svc.restart = 'unless-stopped';
    svc.networks = source.services[role].networks;
    if (role === 'cabinet') svc.ports = source.services[role].ports;
    model.networks[key(role)].driver_opts[driverName] = bridge(lab, role);
    svc.environment.STACK_NETWORK_PREFIX = lab.prefix;
    if (lab.resolvers) svc.dns = lab.resolvers;
    const mount = source.services[role].volumes.find(
      (m) => m.target === '/run/stack-admission.json',
    );
    svc.volumes = svc.volumes.filter((m) => m.target !== mount.target);
    svc.volumes.push(mount, {
      type: 'bind',
      source: join(work, 'probe'),
      target: labPath,
      read_only: true,
      bind: { create_host_path: false },
    });
    const command = svc.command ?? commands[role];
    assert.ok(Array.isArray(command));
    svc.command = [
      'sh',
      '-ec',
      'env -u NODE_OPTIONS node ' +
        labPath +
        '/network-first-request.mjs ' +
        role +
        ' first && exec "$$@"',
      'sh',
      ...command,
    ];
  }
  checkCompose(lab, model);
  return model;
}
if (import.meta.main) {
  const [action, file, work] = process.argv.slice(2);
  const lab = dedicated(file);
  if (action === 'project') console.log(lab.project);
  else if (action === 'check') {
    assertProject(lab);
    const cfg = JSON.parse(compose('config', '--format', 'json'));
    const fixture = cfg.services.gateway.volumes.find((m) => m.target === '/tmp/vk-fixture');
    assert.equal(fixture.source, resolve('../../vk-fixture'));
    assert.equal(
      cfg.services.gateway.environment.NODE_OPTIONS,
      '--import=/tmp/vk-fixture/vk-provider.mjs',
    );
    assert.equal(cfg.services.penek.environment.BOT_BACKUP_SCHEDULE, 'internal');
    assert.equal(cfg.services.cabinet.ports[0].host_ip, '127.0.0.1');
    console.log(fixture.source);
  } else {
    assert.equal(action, 'setup');
    assert.equal(basename(work), lab.project);
    const probe = join(work, 'probe');
    mkdirSync(probe);
    chmodSync(probe, 0o755);
    copyFileSync(
      new URL('./network-first-request.mjs', import.meta.url),
      join(probe, 'network-first-request.mjs'),
    );
    const { ca, ...data } = lab;
    writeFileSync(join(probe, 'manifest.json'), JSON.stringify(data));
    writeFileSync(join(probe, 'ca.pem'), ca);
    for (const name of ['ca.pem', 'manifest.json', 'network-first-request.mjs'])
      chmodSync(join(probe, name), 0o444);
    const model = build(
      lab,
      JSON.parse(readFileSync(join(work, 'active.json'))),
      JSON.parse(readFileSync('compose.yaml')),
      work,
    );
    writeFileSync('compose.yaml', JSON.stringify(model));
  }
}
