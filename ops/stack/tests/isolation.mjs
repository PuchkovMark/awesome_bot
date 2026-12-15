import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
const [role, operator] = process.argv.slice(2);
const channels = {
  gateway: [
    'gateway-data',
    'gateway-init',
    'gateway-penek',
    'gateway-openclaw',
    'gateway-operator',
    'gateway-codex',
  ],
  penek: [
    'penek-data',
    'penek-documents',
    'penek-history',
    'penek-init',
    'penek-operator',
    'penek-service',
    'penek-cabinet',
    'penek-admin',
    'gateway-penek',
  ],
  openclaw: [
    'openclaw-state',
    'openclaw-workspace',
    'openclaw-config',
    'openclaw-init',
    'gateway-openclaw',
    'penek-service',
    'penek-admin',
  ],
  cabinet: ['cabinet-data', 'cabinet-init', 'penek-cabinet'],
};
const privatePaths = {
  gateway: ['/var/lib/gateway/data', '/run/gateway-operator', '/run/awesome-owner-codex'],
  penek: ['/var/lib/penek/data', '/var/lib/penek/documents', '/run/awesome-bot-operator'],
  openclaw: ['/home/node/.openclaw', '/workspace', '/run/awesome-owner-live'],
  cabinet: ['/var/lib/penek-cabinet'],
};
const controls = [
  'FAKE_VK_182_TOKEN',
  'FAKE_OPENCODE_182_PENEK',
  'SECRET_TEST_182_SESSION',
  'FAKE_MINI_182_TOKEN',
  'FAKE_OWNER_182_TOKEN',
  'FAKE_OPENCODE_182_OPENCLAW',
];
function verify(config) {
  assert.deepEqual(Object.keys(config.services).sort(), Object.keys(channels).sort());
  assert.equal(
    new Set(Object.values(config.services).flatMap((service) => Object.keys(service.networks)))
      .size,
    4,
  );
  for (const [name, app] of Object.entries(config.services)) {
    assert.equal(app.user, '1000:1000');
    assert.equal(app.read_only, true);
    assert.ok(!app.privileged && !app.cap_add && !app.depends_on && !app.network_mode && !app.pid);
    assert.deepEqual(app.cap_drop, ['ALL']);
    assert.ok(app.security_opt.includes('no-new-privileges:true'));
    assert.equal(app.ports?.length ?? 0, Number(name === 'cabinet'));
    if (app.ports) assert.equal(app.ports[0].host_ip, '127.0.0.1');
    const binds = app.volumes.filter((v) => v.type === 'bind');
    assert.equal(binds.length, 1);
    assert.equal(binds[0].target, '/run/stack-admission.json');
    assert.equal(binds[0].source, '/run/penek-network/' + config.name + '/' + name + '.json');
    assert.equal(binds[0].read_only, true);
    assert.ok(!binds[0].bind?.create_host_path);
    const volumes = app.volumes.filter((v) => v !== binds[0]);
    assert.deepEqual(volumes.map((v) => v.source).sort(), channels[name].slice().sort());
    for (const v of volumes) {
      assert.equal(v.type, 'volume');
      assert.equal(
        v.read_only === true,
        (name === 'penek' && ['gateway-penek', 'penek-history'].includes(v.source)) ||
          (name === 'cabinet' && v.source === 'penek-cabinet') ||
          (name === 'openclaw' &&
            ['gateway-openclaw', 'penek-admin', 'penek-service', 'openclaw-config'].includes(
              v.source,
            )),
      );
    }
    assert.equal(Object.keys(app.networks).length, 1);
    assert.ok(!app.group_add?.includes('20178') || name === 'penek');
    assert.deepEqual(
      app.secrets.map((v) => v.source).sort(),
      name === 'penek' ? ['penek-prompt', 'penek-settings'] : [name + '-settings'],
    );
    for (const marker of controls) assert.ok(!JSON.stringify(app).includes(marker));
  }
}
if (role === 'config') {
  const profile = JSON.parse(readFileSync(0, 'utf8'));
  verify(profile);
  const wrong = structuredClone(profile);
  wrong.services.cabinet.volumes.push({
    source: '/var/run/docker.sock',
    target: '/var/run/docker.sock',
    type: 'bind',
  });
  assert.throws(() => verify(wrong));
  const shared = structuredClone(profile);
  shared.services.openclaw.volumes[0].source = 'penek-data';
  assert.throws(() => verify(shared));
} else {
  assert.equal(process.getuid(), 1000);
  assert.ok(!existsSync('/var/run/docker.sock') && !existsSync('/run/docker.sock'));
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8');
  assert.ok(!mounts.includes(operator) && !mounts.includes('/run/docker.sock'));
  for (const [name, paths] of Object.entries(privatePaths))
    for (const target of paths) assert.equal(existsSync(target), name === role, target);
  const credentials = readFileSync('/run/secrets/settings', 'utf8');
  const allowed = { gateway: [0], penek: [1, 2], openclaw: [4, 5], cabinet: [3] };
  for (const [index, marker] of controls.entries()) {
    assert.equal(credentials.includes(marker), allowed[role].includes(index));
    assert.ok(!JSON.stringify(process.env).includes(marker));
  }
  assert.throws(() => writeFileSync('/run/secrets/settings', 'x', { flag: 'r+' }));
  assert.throws(() => writeFileSync('/opt/test-182', 'x'));
  if (role === 'openclaw') {
    assert.ok(!process.getgroups().includes(20178));
    assert.throws(() => writeFileSync(process.env.OPENCLAW_CONFIG_PATH, 'x', { flag: 'r+' }));
  }
  console.log(role + ' — права и метаданные проверены. Версия общего ядра ' + release() + '.');
}
