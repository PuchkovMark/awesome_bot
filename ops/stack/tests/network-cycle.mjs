import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, unlinkSync, appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { bootId } from '../runtime/network-admission.mjs';
import { roles } from './network-first-request.mjs';
import {
  assertProject,
  compose,
  dedicated,
  begin,
  finish,
  checkReady,
} from './network-fixtures.mjs';
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
const single = ['restart', 'crash'];
const external = ['docker', 'reboot'];
export function compare(action, before, after, selected) {
  assert.deepEqual(Object.keys(after.apps).sort(), [...roles].sort());
  if (action === 'reboot') assert.notEqual(before.boot, after.boot);
  else assert.equal(before.boot, after.boot);
  if (action === 'docker') assert.notEqual(before.daemon, after.daemon);
  for (const role of roles) {
    const a = before.apps[role],
      b = after.apps[role];
    assert.equal(b.health, 'healthy');
    if (action === 'first') {
      assert.equal(a, undefined);
      continue;
    }
    assert.ok(a && a.id && a.started);
    if (!selected.includes(role)) {
      assert.equal(a.id, b.id);
      assert.equal(a.started, b.started);
    } else {
      assert.notEqual(a.started, b.started);
      if (single.includes(action)) {
        assert.equal(a.id, b.id);
        if (action === 'crash') assert.ok(b.restarts > a.restarts);
      }
      if (['recreate', 'networks'].includes(action)) assert.notEqual(a.id, b.id);
      if (action === 'networks') assert.notEqual(a.network, b.network);
    }
  }
}
function snapshot() {
  const apps = {};
  const format =
    '{{.Id}} {{.State.StartedAt}} {{.State.Health.Status}} {{.RestartCount}} {{range .NetworkSettings.Networks}}{{.NetworkID}}{{end}}';
  for (const role of roles) {
    const id = compose('ps', '--all', '-q', role);
    if (!id) continue;
    assert.match(id, /^[a-f0-9]{64}$/);
    const [cid, started, health, restarts, network] = docker(
      'inspect',
      '--format',
      format,
      id,
    ).split(' ');
    assert.equal(id, cid);
    apps[role] = { id, started, health, restarts: +restarts, network };
  }
  const daemon = execFileSync(
    'systemctl',
    ['show', 'docker.service', '-p', 'InvocationID', '--value'],
    { encoding: 'utf8' },
  ).trim();
  assert.match(daemon, /^[a-f0-9]{32}$/);
  return {
    boot: bootId(),
    daemon,
    apps,
    at: new Date().toISOString(),
    docker: docker('version', '--format', '{{.Server.Version}}'),
  };
}
async function ready() {
  for (let n = 0; n < 120; n++) {
    const state = snapshot();
    if (roles.every((r) => state.apps[r]?.health === 'healthy')) return state;
    await sleep(3000);
  }
  throw Error('Роли не восстановились.');
}
async function main([file, mode = 'local', role]) {
  const lab = dedicated(file);
  assertProject(lab);
  const pending = lab.project + '.pending.json';
  const log = lab.project + '.cycles.jsonl';
  async function end({ action, series, before }) {
    const after = await ready();
    compare(action, before, after, series.selected);
    const early = await finish(file, series);
    const final = await checkReady(file);
    const result = {
      trial: series.trial,
      action,
      selected: series.selected,
      before,
      after,
      early,
      final,
    };
    appendFileSync(log, JSON.stringify(result) + '\n', { mode: 0o600 });
    console.log(action, JSON.stringify({ early, final }));
  }
  if (mode === 'resume') {
    const state = JSON.parse(readFileSync(pending, 'utf8'));
    assert.ok(external.includes(state.action));
    await end(state);
    unlinkSync(pending);
    return;
  }
  assert.ok(!existsSync(pending), 'Сначала завершите измерение после отказа.');
  async function run(action, target) {
    const before = snapshot();
    const selected = single.includes(action) ? [target] : roles;
    assert.ok(selected.every((r) => roles.includes(r)));
    if (action === 'first')
      assert.equal(Object.keys(before.apps).length, 0, 'Первый запуск требует пустого стенда.');
    else assert.ok(roles.every((r) => before.apps[r]?.health === 'healthy'));
    const series = await begin(file, selected);
    if (external.includes(action)) {
      writeFileSync(pending, JSON.stringify({ before, action, series }), {
        flag: 'wx',
        mode: 0o600,
      });
      console.log(
        'Контроль принят. После внешнего перезапуска выполните resume без восстановления правил.',
      );
      return;
    }
    switch (action) {
      case 'restart':
        compose('restart', target);
        break;
      case 'crash':
        // Завершаем только дочерний процесс тестовой роли, без сигналов PID на основной ОС.
        compose(
          'exec',
          '-T',
          target,
          'node',
          '-e',
          `
          const {app}=JSON.parse(require('fs').readFileSync('/tmp/penek184-first.json'));
          if(!Number.isInteger(app)||app<=1)process.exit(2);
          process.kill(app,'SIGKILL')`,
        );
        await sleep(3000);
        break;
      case 'recreate':
        compose('up', '-d', '--force-recreate');
        break;
      case 'networks':
        compose('down');
        compose('up', '-d');
        break;
      case 'first':
        compose('up', '-d');
        break;
      default:
        throw Error('Неизвестный тип перезапуска.');
    }
    await end({ action, series, before });
  }
  if (mode === 'local') {
    await run('first');
    for (const action of single) for (const name of roles) await run(action, name);
    await run('recreate');
    await run('networks');
  } else await run(mode, role);
}
if (import.meta.main) await main(process.argv.slice(2));
