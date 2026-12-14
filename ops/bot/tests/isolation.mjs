import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { connect } from 'node:net';
import { resolve } from 'node:path';

const [role, arg] = process.argv.slice(2);
const admin = '/run/awesome-bot-admin';
const service = '/run/awesome-bot-service';
const operator = '/run/awesome-bot-operator';
const cabinet = '/run/awesome-cabinet-bot';
const documents = '/var/lib/penek/documents';
const database = '/var/lib/penek/data';
const sessions = '/var/lib/penek-cabinet';
const state = '/home/node/.openclaw';

function verifyProfile(config, work, offline) {
  const channels = {
    bot: {
      [database]: 'database',
      [documents]: 'documents',
      [operator]: 'operator',
      [service]: 'service',
      [cabinet]: 'web',
      [admin]: null,
    },
    cabinet: { [sessions]: 'cabinet', [cabinet]: 'web' },
    openclaw: {
      '/workspace': 'openclaw/sqlite/workspace',
      [state]: 'openclaw/sqlite/state',
      '/run/awesome-owner-live': 'openclaw/sqlite/live',
      [service]: 'service',
      [admin]: null,
    },
  };
  if (offline)
    Object.assign(channels.bot, {
      '/fixtures': resolve('tests/fixtures/documents'),
      '/opt/awesome-bot-app/check-documents.mjs': resolve('ops/bot/tests/documents.mjs'),
      '/opt/awesome-bot-app/dist/app/cli.js': resolve('ops/bot/tests/service-child.mjs'),
    });
  assert.deepEqual(Object.keys(config.services).sort(), ['bot', 'cabinet', 'openclaw']);
  for (const [name, app] of Object.entries(config.services)) {
    assert.equal(app.read_only, true);
    assert.equal(app.restart, 'unless-stopped');
    assert.deepEqual(app.cap_drop, ['ALL']);
    assert.ok(app.security_opt.includes('no-new-privileges:true'));
    for (const setting of [
      'privileged',
      'cap_add',
      'pid',
      'ipc',
      'devices',
      'extra_hosts',
      'volumes_from',
      'depends_on',
    ])
      assert.ok(!app[setting], setting);
    assert.ok(!app.group_add?.includes('20178') === (name !== 'bot'));
    assert.ok(!JSON.stringify(app.environment).includes(work));
    assert.ok(!app.environment.DOCKER_HOST);
    if (offline) {
      assert.equal(app.network_mode, 'none');
      assert.ok(!app.ports?.length);
    } else {
      assert.deepEqual(Object.keys(app.networks), [
        { bot: 'vk', cabinet: 'cabinet', openclaw: 'model' }[name],
      ]);
    }
    const expected = channels[name];
    assert.equal(app.volumes.length, Object.keys(expected).length);
    for (const volume of app.volumes) {
      const { source, target } = volume;
      assert.ok(Object.hasOwn(expected, target), target);
      if (target === admin) {
        assert.equal(volume.type, 'volume');
        assert.equal(source, 'bot-admin');
      } else {
        assert.equal(volume.type, 'bind');
        assert.equal(source, resolve(work, expected[target]));
      }
      if (
        (target.startsWith('/run/') && name !== 'bot') ||
        target === '/fixtures' ||
        target.startsWith('/opt/')
      )
        assert.equal(volume.read_only, true);
    }
    if (name !== 'bot') assert.ok(!app.environment.VK_TOKEN);
    if (name === 'openclaw') {
      assert.deepEqual(app.secrets.map((s) => s.source).sort(), ['gateway_token', 'model_key']);
      for (const secret of app.secrets)
        assert.equal(
          config.secrets[secret.source].file,
          resolve(work, 'openclaw/secrets', secret.source),
        );
    } else assert.ok(!app.secrets);
  }
}

if (role === 'config' || role === 'offline') {
  const profile = JSON.parse(readFileSync(0, 'utf8'));
  verifyProfile(profile, arg, role === 'offline');
  // Негативные макеты никогда не передаются Docker.
  const wrong = structuredClone(profile);
  wrong.services.openclaw.volumes[0].source = resolve(arg, 'database');
  assert.throws(() => verifyProfile(wrong, arg, role === 'offline'));
  const unsafe = structuredClone(profile);
  unsafe.services.cabinet.volumes.push({
    source: '/var/run/docker.sock',
    target: '/var/run/docker.sock',
    type: 'bind',
  });
  assert.throws(() => verifyProfile(unsafe, arg, role === 'offline'));
} else {
  assert.ok(['bot', 'cabinet', 'openclaw'].includes(role));
  assert.notEqual(process.getuid(), 0);
  const blocked = {
    bot: ['/workspace', state, sessions, '/run/secrets/gateway_token'],
    openclaw: [database, documents, sessions, cabinet, operator],
    cabinet: ['/workspace', state, database, documents, service, operator, admin],
  };
  for (const path of [
    '/var/run/docker.sock',
    '/run/docker.sock',
    '/run/awesome-bot-documents',
    ...blocked[role],
  ])
    assert.ok(!existsSync(path), path);
  if (role !== 'bot') assert.equal(process.env.VK_TOKEN, undefined);
  if (role === 'bot') {
    const probe = connect(admin + '/control.sock');
    let bytes = 0;
    probe.on('data', (data) => {
      bytes += data.length;
    });
    await once(probe, 'close', { signal: AbortSignal.timeout(4000) });
    assert.equal(bytes, 0);
  }
  if (role === 'openclaw') {
    assert.ok(!process.getgroups().includes(20178));
    const socket = connect(admin + '/control.sock');
    try {
      await assert.rejects(once(socket, 'connect'), { code: 'EACCES' });
    } finally {
      socket.destroy();
    }
    assert.ok(!readFileSync(process.env.OPENCLAW_CONFIG_PATH, 'utf8').includes('bot-admin'));
  }
  if (arg === 'files') {
    const own = role === 'bot' ? documents : '/workspace';
    const other = role === 'bot' ? 'openclaw' : 'bot';
    const foreign = role === 'bot' ? '/workspace' : documents;
    const bytes = readFileSync(own + '/Отчёт.xlsx');
    assert.ok(bytes.includes(role + '-178-') && !bytes.includes(other + '-178-'));
    assert.equal(readFileSync(own + '/' + role + '-private', 'utf8'), role + '-file-178');
    const foreignFile = foreign + '/' + other + '-private';
    const link = own + '/test-link';
    symlinkSync(foreignFile, link);
    try {
      for (const path of [foreignFile, link]) {
        assert.throws(() => readFileSync(path), { code: 'ENOENT' });
        assert.equal(existsSync(path), false);
      }
    } finally {
      unlinkSync(link);
    }
  }
}
