import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { prepare } from '../runtime/installation.mjs';
import { settings } from '../runtime/settings.mjs';

function fixture(t) {
  const work = mkdtempSync(join(tmpdir(), 'penek-init-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const dir = (name) => {
    const path = join(work, name);
    mkdirSync(path, { mode: 0o700, recursive: true });
    return path;
  };
  return { work, dir };
}
for (const role of ['gateway', 'penek', 'openclaw', 'cabinet']) {
  test(role + ' сохраняет данные после обрыва и отказывается подменить том', (t) => {
    const { work, dir } = fixture(t);
    const init = dir('init');
    const data = dir('data');
    const documents = dir('documents');
    const file =
      role === 'openclaw' ? join(data, 'state/openclaw.sqlite') : join(data, 'base.sqlite');
    const env = {
      STACK_INSTALLATION_ID: 'fixture-A',
      VK_GROUP_ID: '42',
      BOT_OWNER_ID: 'vk:73',
      DATABASE_PATH: file,
      WEB_AUTH_DATABASE_PATH: file,
      OPENCLAW_WORKSPACE: documents,
      OPENCLAW_STATE_DIR: data,
      DOCUMENT_WORKSPACE_DIR: documents,
    };
    if (role === 'openclaw') {
      const live = dir('live');
      env.OPENCLAW_CONFIG_PATH = join(live, 'openclaw.json');
      writeFileSync(env.OPENCLAW_CONFIG_PATH, '{}');
      writeFileSync(join(live, 'layout.json'), '{}');
    }
    const bootstrap = () => prepare(role, env, init);
    assert.equal(bootstrap().ready, false);
    const stamp = readFileSync(join(init, 'installation.json'), 'utf8');
    assert.equal(bootstrap().complete(), false);
    assert.equal(readFileSync(join(init, 'installation.json'), 'utf8'), stamp);
    if (role === 'openclaw') dir('data/state');
    const db = new DatabaseSync(file);
    db.exec(
      {
        gateway:
          'CREATE TABLE gateway_stream(id INTEGER, community INTEGER); INSERT INTO gateway_stream VALUES(1,42);',
        openclaw: 'CREATE TABLE agent_databases(agent_id TEXT);',
        penek: 'CREATE TABLE messages(id INTEGER);',
        cabinet: 'CREATE TABLE sessions(id INTEGER);PRAGMA application_id=0x41574231;',
      }[role],
    );
    db.exec("CREATE TABLE custom(setting TEXT);INSERT INTO custom VALUES('сохранено');");
    db.exec('BEGIN EXCLUSIVE');
    assert.equal(bootstrap().complete(), false);
    assert.equal(readFileSync(join(init, 'installation.json'), 'utf8'), stamp);
    db.exec('COMMIT');
    db.close();
    // Подготовка прерывается после создания БД, до записи готовности в отдельном томе.
    assert.equal(bootstrap().complete(), true);
    assert.equal(bootstrap().ready, true);
    const handoff = join(init, '.transition');
    writeFileSync(handoff, 'preparing');
    assert.throws(bootstrap);
    rmSync(handoff);
    if (role === 'openclaw') {
      writeFileSync(env.OPENCLAW_CONFIG_PATH, '{"model":"foreign"}');
      assert.throws(bootstrap);
      writeFileSync(env.OPENCLAW_CONFIG_PATH, '{}');
      assert.equal(bootstrap().ready, true);
    }
    const check = new DatabaseSync(file, { readOnly: true });
    assert.equal(check.prepare('SELECT setting FROM custom').get().setting, 'сохранено');
    check.close();
    assert.throws(() => prepare(role, { ...env, STACK_INSTALLATION_ID: 'fixture-B' }, init));
    assert.throws(() => prepare(role, env, dir('lost-init')));
    const hold = join(work, 'hold');
    for (const path of [data, ...(['penek', 'openclaw'].includes(role) ? [documents] : [])]) {
      renameSync(path, hold);
      mkdirSync(path, { mode: 0o700 });
      assert.throws(bootstrap);
      renameSync(hold, path);
    }
    renameSync(file, hold);
    assert.throws(bootstrap);
    symlinkSync(hold, file);
    assert.throws(bootstrap);
    rmSync(file);
    writeFileSync(file, '');
    assert.throws(bootstrap);
    const other = new DatabaseSync(file);
    other.exec('CREATE TABLE foreign_store(id INTEGER)');
    other.close();
    assert.throws(bootstrap);
    assert.throws(() => prepare(role, env, dir('import'), true));
  });
}
test('настройки отделяют секреты ролей, не пропускают лишнее и не раскрывают значение', (t) => {
  const { work } = fixture(t);
  const file = join(work, 'settings');
  const env = {
    BOT_OWNER_ID: 'vk:73',
    VK_GROUP_ID: '42',
    LLM_MODEL: 'stub',
    MODEL_CONTEXT_TOKENS: '48000',
    WEB_ORIGIN: 'http://localhost',
    VK_MINI_APP_ID: '32',
  };
  for (const [role, required] of Object.entries({
    gateway: 'VK_TOKEN',
    penek: 'OPENCODE_API_KEY',
    openclaw: 'OPENCODE_API_KEY',
    cabinet: 'VK_MINI_APP_SECRET',
  })) {
    writeFileSync(file, '', { mode: 0o600 });
    assert.throws(() => settings(role, env, file), new RegExp(role + '.*' + required, 'u'));
    writeFileSync(file, 'NODE_OPTIONS=private_fixture\n');
    assert.throws(
      () => settings(role, env, file),
      (error) => !String(error).includes('private_fixture'),
    );
    writeFileSync(file, 'VK_TOKEN=private_fixture\n');
    if (role !== 'gateway') assert.throws(() => settings(role, env, file));
  }
  writeFileSync(file, 'OPENCODE_API_KEY=ab=$1#x\nHARNESS_GATEWAY_TOKEN=local');
  const result = settings('openclaw', env, file);
  assert.equal(result.OPENCODE_API_KEY, 'ab=$1#x');
  assert.equal(result.OPENCLAW_GATEWAY_TOKEN, 'local');
  assert.ok(!('HARNESS_GATEWAY_TOKEN' in result));
});

for (const role of ['gateway', 'penek', 'openclaw', 'cabinet']) {
  for (const scenario of ['start', 'rollback', 'prepared', 'lost', 'foreign', 'race']) {
    test(role + ' — первый запуск и возврат, ' + scenario, async (t) => {
      const { dir } = fixture(t);
      const init = dir('init');
      const data = dir('data');
      const file =
        role === 'openclaw' ? join(dir('data/state'), 'openclaw.sqlite') : join(data, 'db');
      const env = {
        STACK_INSTALLATION_ID: 'test-project',
        VK_GROUP_ID: '42',
        BOT_OWNER_ID: 'vk:73',
        DATABASE_PATH: file,
        WEB_AUTH_DATABASE_PATH: file,
        OPENCLAW_STATE_DIR: data,
        OPENCLAW_WORKSPACE: dir('workspace'),
        DOCUMENT_WORKSPACE_DIR: dir('docs'),
      };
      const db = new DatabaseSync(file);
      db.exec('PRAGMA journal_mode=WAL');
      db.exec(
        {
          openclaw: 'CREATE TABLE agent_databases(id INTEGER)',
          penek: 'CREATE TABLE messages(id INTEGER)',
          cabinet: 'CREATE TABLE sessions(id INTEGER); PRAGMA application_id=0x41574231',
          gateway:
            'CREATE TABLE gateway_stream(id INTEGER, community INTEGER); INSERT INTO gateway_stream VALUES(1,42)',
        }[role],
      );
      db.close();
      const id = '00000000-0000-4000-8000-000000000042';
      writeFileSync(join(init, '.transition'), id, { mode: 0o600 });
      const start = () => prepare(role, env, init);
      assert.throws(start);
      const registered = prepare(role, env, init, true);
      assert.equal(registered.complete(), true);
      const { volume } = registered;
      const control = (action, expected = volume) =>
        prepare(role, env, init, true, { id, action, volume: expected }).state;
      assert.equal(control('inspect'), 'held');
      assert.throws(() => control('retire', 'unknown'));
      if (scenario !== 'prepared') assert.equal(control('release'), 'open');
      if (scenario === 'lost' || scenario === 'foreign') {
        const marker = join(init, '.transition-open');
        if (scenario === 'lost') rmSync(marker);
        else writeFileSync(marker, id.replace('42', '43'));
        assert.throws(start);
        assert.throws(() => control('retire'));
      } else if (scenario === 'start') {
        assert.equal(start().ready, true);
        assert.equal(start().ready, true);
        assert.throws(() => control('retire'));
        assert.throws(() => control('release'));
      } else if (scenario === 'race') {
        const { execFile } = await import('node:child_process');
        const invoke = (retire) =>
          new Promise((resolve) => {
            const code = `
            import { prepare } from './ops/stack/runtime/installation.mjs';
            const args = JSON.parse(process.argv[1]);
            try { prepare(...args); } catch { process.exitCode=23; }
          `;
            execFile(
              process.execPath,
              [
                '--input-type=module',
                '-e',
                code,
                JSON.stringify([
                  role,
                  env,
                  init,
                  retire,
                  retire ? { id, volume, action: 'retire' } : null,
                ]),
              ],
              (error) => resolve(error?.code ?? 0),
            );
          });
        const [started, retired] = await Promise.all([invoke(false), invoke(true)]);
        assert.deepEqual([started, retired].sort(), [0, 23]);
        if (!started) assert.throws(() => control('retire'));
        else assert.throws(start);
      } else {
        assert.equal(control('retire'), 'retired');
        assert.equal(control('retire'), 'retired');
        assert.throws(start);
        assert.throws(() => control('release'));
      }
    });
  }
}
