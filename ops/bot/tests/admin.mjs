// Выполняется только внешним испытателем. Оба контейнера — участники временного проекта.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const [project, openclaw, bot] = process.argv.slice(2);
assert.match(project, /^penek(?:178|182)-[a-z0-9]{8}$/u);
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 10_000 });
}

for (const [role, id] of [
  [project.startsWith('penek182-') ? 'penek' : 'bot', bot],
  ['openclaw', openclaw],
]) {
  assert.match(id, /^[a-f0-9]{64}$/u);
  const [record] = JSON.parse(docker('inspect', id));
  assert.equal(record.Config.Labels['com.docker.compose.project'], project);
  assert.equal(record.Config.Labels['com.docker.compose.service'], role);
  assert.equal(record.HostConfig.NetworkMode, 'none');
  assert.ok(
    record.Mounts.every(
      (m) =>
        m.Type !== 'bind' ||
        m.Source.toLowerCase().startsWith('/tmp/' + project + '/') ||
        m.RO === true ||
        m.RW === false,
    ),
  );
}
const child = spawn('docker', [
  'exec',
  '-i',
  '--user',
  '20178:20178',
  openclaw,
  'script',
  '-qefc',
  'node /app/admin-session.mjs',
  '/dev/null',
]);
const exited = once(child, 'exit');
let output = '';
let done = false;
child.once('exit', () => {
  done = true;
});
child.stdout.setEncoding('utf8');
child.stdout.on('data', (data) => {
  output += data;
});
async function wait(marker) {
  const deadline = Date.now() + 50_000;
  while (!output.includes(marker)) {
    if (done || Date.now() >= deadline) throw Error('Консоль не достигла следующего состояния');
    await delay(50);
  }
  const previous = output;
  assert.ok(!previous.includes('FAKE_VK_SECRET_178'));
  output = '';
  return previous;
}

function send(text) {
  child.stdin.write(text + '\n');
}
async function run(text, marker = 'Пенёк > ') {
  send(text);
  return wait(marker);
}
const instance = (text) => {
  const id = text.match(/"instance":"([a-f0-9-]+)"/u)?.[1];
  assert.ok(id);
  return id;
};

try {
  await wait('Введите ВКЛЮЧИТЬ');
  const initial = instance(await run('ВКЛЮЧИТЬ'));
  assert.match(await run('logs'), /"event":"(?:application_ready|queue_stats)"/u);
  assert.match(await run('stop'), /"state":"stopped"/u);
  const started = await run('start');
  assert.match(started, /"state":"ready"/u);
  const current = instance(started);
  // Процесс готов раньше, чем завершается присоединение к каналу шлюза.
  const deadline = Date.now() + 15_000;
  let status = started;
  while (!status.includes('"vk":"connected"') && Date.now() < deadline) {
    assert.match(status, /"state":"ready"/u);
    assert.equal(instance(status), current);
    await delay(200);
    status = await run('status');
  }
  assert.equal(instance(status), current);
  assert.match(status, /"vk":"connected"/u);
  assert.notEqual(current, initial);
  const restarted = await run('restart');
  assert.match(restarted, /"state":"ready"/u);
  assert.notEqual(instance(restarted), current);
  const prompt = 'penek$ ';
  await run('terminal', prompt);
  const ask = async (text) =>
    (await run(text, prompt)).replaceAll('\r', '').split('\n').slice(1, -1).join('\n');
  assert.equal(await ask('pwd'), '/var/lib/penek/documents');
  assert.equal(await ask('test -t 0 && echo interactive'), 'interactive');
  assert.match(
    await ask(
      'sqlite3 -readonly -cmd ".timeout 5000" "$DATABASE_PATH" "SELECT chat_id FROM chat_connections;"',
    ),
    /^vk:2000000004$/mu,
  );
  assert.match(
    await ask(
      'sqlite3 -cmd ".timeout 5000" "$DATABASE_PATH" "CREATE TABLE forbidden_test(i INTEGER);"',
    ),
    /readonly/u,
  );
  assert.equal(
    await ask('echo FROM_ADMIN_178 >admin-marker && cat admin-marker'),
    'FROM_ADMIN_178',
  );
  assert.equal(await ask('echo "${VK_TOKEN:-absent}"'), 'absent');
  for (const file of [
    '/proc/1/environ',
    '/run/awesome-bot-operator',
    '/workspace',
    '/var/run/docker.sock',
    '/run/awesome-bot-service',
  ]) {
    const read = file.endsWith('environ') ? 'cat ' : 'ls ';
    const result = await ask(
      read + file + ' >/dev/null 2>&1 && echo denied-test-failed || echo blocked',
    );
    assert.equal(result, 'blocked');
  }
  assert.equal(
    await ask('python3 -c "import socket; socket.socket()" 2>/dev/null || echo blocked'),
    'blocked',
  );
  // Обычный чат не наследует ни терминал, ни его права.
  execFileSync('docker', ['exec', '-i', openclaw, 'node', '--input-type=module', '-', 'openclaw'], {
    input: readFileSync(new URL('./isolation.mjs', import.meta.url)),
    timeout: 10000,
  });
  send('exit');
  assert.equal((await exited)[0], 0);
  const logs = docker('logs', bot);
  assert.match(logs, /"operation":"terminal","result":"started"/u);
  assert.match(logs, /"operation":"close","result":"closed"/u);
  assert.ok(!/FAKE_VK_SECRET_178|FROM_ADMIN_178|forbidden_test/u.test(logs));
} finally {
  child.stdin.end();
  if (!done) child.kill();
}
