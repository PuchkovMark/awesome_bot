import { test } from 'node:test';
import assert from 'node:assert/strict';
import { policy, reconcile } from '../network/policy.mjs';
import { protect } from '../network/operator.mjs';
import { snapshot } from './network-snapshot.mjs';

function memory() {
  return {
    table: null,
    count: 0,
    read() {
      return this.table;
    },
    canonical: (source) => source,
    check(source) {
      assert.doesNotMatch(source, /flush|delete.*foreign/);
    },
    replace(source) {
      this.count++;
      this.table = source.replace(/^delete table .*\n/, '');
    },
  };
}
test('только проектные мосты, DNAT и закрытые маршруты проверяются до DNS и HTTPS', () => {
  const { site, links, routes } = snapshot();
  site.legacy = { penek: 'br-bbbb11112222' };
  site.ipv4.dns = ['23.184.9.10'];
  const { source } = policy(site, links, routes);
  for (const name of ['lab184-vk', 'lab184-bot', 'lab184-claw', 'lab184-web', 'br-bbbb11112222']) {
    assert.ok(source.includes('iifname "' + name + '" counter drop'));
    assert.ok(source.includes('iifname "' + name + '" jump outgoing'));
  }
  for (const rule of [
    'ct status dnat',
    'ip daddr 169.254.0.0/16',
    'ip6 daddr != 2000::/3',
    'ip daddr 23.184.0.0/24',
    'ip6 daddr 2600:184::/48',
  ]) {
    assert.ok(source.indexOf(rule) >= 0 && source.indexOf(rule) < source.indexOf('dport 53'));
  }
  assert.equal(source.match(/ct state established/g).length, 1);
  assert.match(
    source,
    /iifname "lab184-web" ct direction reply ct state established tcp sport 5174 counter accept/,
  );
  assert.equal(source.match(/dport 443/g).length, 2);
  assert.doesNotMatch(source, /flush|iifname "br-\*"|dport 80\b/);
});
test('идемпотентность, ошибка проверки, испорченная запись, конфликт владельцев', () => {
  const { site, links, routes } = snapshot(),
    backend = memory();
  const first = policy(site, links, routes);
  assert.ok(reconcile(first, backend, true));
  assert.equal(reconcile(first, backend, true), false);
  assert.equal(backend.count, 1);
  site.ipv4.closed.push('23.184.11.0/24');
  const updated = policy(site, links, routes);
  assert.throws(() => reconcile(updated, backend));
  const check = backend.check;
  backend.check = () => {
    throw Error('nft --check');
  };
  assert.throws(() => reconcile(updated, backend, true));
  assert.equal(backend.table, first.source);
  backend.check = check;
  const replace = backend.replace;
  backend.replace = function () {
    this.table = 'повреждение';
    this.replace = replace;
  };
  assert.throws(() => reconcile(updated, backend, true));
  assert.equal(backend.table, first.source);
  assert.ok(reconcile(updated, backend, true));
  backend.table = 'table inet penek_lab184 { chain foreign {} }';
  assert.throws(() => reconcile(updated, backend, true));
  assert.match(backend.table, /foreign/);
});
test('оператор не принимает готовность контейнеров и отметки за действующие правила', () => {
  const d = snapshot(),
    backend = memory(),
    issued = [];
  const run = (action) => protect({ ...d, backend, action, issue: (flag) => issued.push(flag) });
  assert.throws(() => run('verify'));
  backend.check = () => {
    throw Error('check');
  };
  assert.throws(() => run('prepare'));
  assert.deepEqual(issued, []);
  backend.check = () => {};
  run('prepare');
  run('verify');
  assert.deepEqual(issued, [true, false]);
  backend.table = null;
  assert.throws(() => run('verify'));
  assert.deepEqual(issued, [true, false]);
});
