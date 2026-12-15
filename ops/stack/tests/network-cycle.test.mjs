import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roles } from './network-first-request.mjs';
import { compare } from './network-cycle.mjs';

function sample(n) {
  return {
    boot: 'first',
    daemon: 'a',
    apps: Object.fromEntries(
      roles.map((role) => [
        role,
        { id: role + n, started: n, network: role + n, health: 'healthy', restarts: 0 },
      ]),
    ),
  };
}
test('при одиночном сбое нужны прежние соседи и новый запуск той же роли', () => {
  const before = sample(1),
    after = sample(1);
  after.apps.penek.started = 2;
  compare('restart', before, after, ['penek']);
  assert.throws(() => compare('crash', before, after, ['penek']));
  after.apps.penek.restarts++;
  compare('crash', before, after, ['penek']);
  after.apps.cabinet.started++;
  assert.throws(() => compare('restart', before, after, ['penek']));
});
test('нужны отдельные подтверждения замены сетей, демона и идентификатора загрузки', () => {
  const before = sample(1),
    after = sample(2);
  compare('networks', before, after, roles);
  after.apps.gateway.network = before.apps.gateway.network;
  assert.throws(() => compare('networks', before, after, roles));
  assert.throws(() => compare('docker', before, after, roles));
  after.daemon = 'b';
  compare('docker', before, after, roles);
  assert.throws(() => compare('reboot', before, after, roles));
  after.boot = 'second';
  compare('reboot', before, after, roles);
  after.apps.cabinet.health = 'starting';
  assert.throws(() => compare('reboot', before, after, roles));
});
