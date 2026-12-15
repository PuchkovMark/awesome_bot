import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { checkBridges, checkCompose, installation, routePolicy } from '../network/installation.mjs';
import { snapshot } from './network-snapshot.mjs';
import { build } from './network-model.mjs';

test('предварительный расчёт повторяем, закрывает VPN и не меняет снимок', () => {
  const data = snapshot(),
    before = structuredClone(data);
  const { site, links, routes, docker } = data;
  const result = routePolicy(site, links, routes);
  assert.deepEqual(result, routePolicy(site, links, routes));
  assert.ok(result.ipv4.closed.includes('23.184.0.0/24'));
  assert.ok(result.ipv6.closed.includes('2600:184::/48'));
  checkBridges(site, links, docker, true);
  assert.deepEqual(data, before);
});
test('нет ошибочного допуска при неоднозначном владельце или неполной маршрутизации', () => {
  const { site } = snapshot();
  for (const other of [
    { ...site, prefix: 'second' },
    { ...site, project: 'another' },
  ])
    assert.throws(() => installation(site, [other]));
  for (const mutate of [
    (d) => (d.site.prefix = 'a*/#'),
    (d) => (d.site.project = '..'),
    (d) => d.site.ipv4.closed.push('10.0.0.0/8 counter accept'),
    (d) => d.site.ipv6.dns.push('::1%lo'),
    (d) => delete d.site.ipv4,
    (d) => delete d.routes.ipv6,
    (d) => d.routes.ipv4.push({ dev: 'vpn', dst: 'default' }),
    (d) => d.routes.ipv4.shift(),
    (d) => d.routes.ipv6.push({ table: 'other' }),
    (d) => (d.links[0].flags = []),
  ]) {
    const d = snapshot();
    mutate(d);
    assert.throws(() => routePolicy(d.site, d.links, d.routes));
  }
});
test('на загрузке нет Docker, после запуска нужны точные имена и конечные точки', () => {
  const { site, links } = snapshot();
  checkBridges(site, links.slice(0, 1), null);
  assert.throws(() => checkBridges(site, links, null));
  for (const mutate of [
    (d) => (d.docker.networks[0].Containers.other = {}),
    (d) => (d.docker.networks[0].Labels['com.docker.compose.project'] = 'other'),
    (d) => (d.docker.containers[0].Config.Labels['com.docker.compose.service'] = 'cabinet'),
    (d) => (d.docker.containers[0].NetworkSettings.Networks.foreign = {}),
    (d) => (d.docker.networks[0].EnableIPv6 = false),
    (d) => (d.docker.containers[1].add = ['NET_ADMIN']),
    (d) => (d.docker.containers[2].mounts[0].RW = true),
    (d) => (d.docker.containers[3].ports['5174/tcp'][0].HostIp = '0.0.0.0'),
    (d) => (d.links[1].linkinfo.info_kind = 'dummy'),
    (d) => d.links.pop(),
    (d) => d.docker.networks.pop(),
  ]) {
    const d = snapshot();
    mutate(d);
    assert.throws(() => checkBridges(d.site, d.links, d.docker, true));
  }
});
test('штатный Compose с вымышленными параметрами, без демона и .env', () => {
  const { site } = snapshot();
  const model = JSON.parse(
    execFileSync(
      'docker',
      ['compose', '--env-file', '/dev/null', '-f', 'compose.yaml', 'config', '--format', 'json'],
      {
        cwd: new URL('../../../', import.meta.url),
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          COMPOSE_DISABLE_ENV_FILE: '1',
          COMPOSE_PROJECT_NAME: site.project,
          STACK_NETWORK_PREFIX: site.prefix,
        },
      },
    ),
  );
  checkCompose(site, model);
  for (const svc of Object.values(model.services)) {
    assert.deepEqual(svc.cap_drop, ['ALL']);
    assert.ok(!svc.privileged && !svc.cap_add && !svc.network_mode);
  }
  assert.equal(model.services.cabinet.ports[0].host_ip, '127.0.0.1');
  const offline = structuredClone(model);
  for (const role of Object.values(offline.services)) {
    delete role.networks;
    role.network_mode = 'none';
  }
  offline.services.openclaw.command = ['node', '/synthetic.mjs'];
  const lab = build(site, model, offline, '/tmp/synthetic');
  assert.equal(lab.services.openclaw.command.at(-1), '/synthetic.mjs');
  assert.match(lab.services.gateway.command[2], /gateway first/);
  assert.equal(lab.services.penek.command.at(-1), 'start');
  assert.ok(!lab.services.cabinet.network_mode);
  assert.ok(!JSON.stringify(model).includes('network-first-request'));
  model.services.penek.networks.vk = {};
  assert.throws(() => checkCompose(site, model));
});
