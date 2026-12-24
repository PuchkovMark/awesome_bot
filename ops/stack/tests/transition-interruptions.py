"""Проверка оператора и реальных SQLite в одноразовых каталогах без Docker и сети."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from uuid import uuid4

sys.path.insert(0, 'ops/stack')
import transition as operator


def unexpected(*args):
    raise AssertionError('Неожиданный вызов Docker')


def run(*args):
    return subprocess.run(['node', *args], text=True, check=True, capture_output=True).stdout


def query(file, sql):
    with sqlite3.connect(file) as db:
        return db.execute(sql).fetchone()


def simulate(root, started=None):
    stage = root/'handoff'
    old = root/'source'
    for folder in (stage, old, stage/'channel'):
        folder.mkdir()
    source = old/'old.sqlite'
    gateway = root/'gateway'/'data'/'db'
    bundle = stage/'channel'/'routes.json'
    identity = str(uuid4())
    environments = {}
    for role in operator.targets:
        base = root/role
        for part in ('init', 'data', 'docs'):
            (base/part).mkdir(parents=True)
        (base/'init'/'.transition').write_text(identity)
        file = base/'data'/'db'
        environments[role] = dict(STACK_INSTALLATION_ID='stand', VK_GROUP_ID='314', BOT_OWNER_ID='vk:73',
            DATABASE_PATH=str(file), WEB_AUTH_DATABASE_PATH=str(file), DOCUMENT_WORKSPACE_DIR=str(base/'docs'),
            OPENCLAW_STATE_DIR=str(base/'data'), OPENCLAW_WORKSPACE=str(base/'docs'))
    (root/'openclaw/data/state').mkdir()
    query(root/'openclaw/data/state/openclaw.sqlite', 'CREATE TABLE agent_databases(id INTEGER)')
    query(root/'penek/data/db', 'CREATE TABLE messages(id INTEGER)')
    cabinet = root/'cabinet/data/db'
    with sqlite3.connect(cabinet) as db:
        db.executescript('PRAGMA application_id=0x41574231; CREATE TABLE sessions(id INTEGER); INSERT INTO sessions VALUES(1)')
    run('--input-type=module', '-e', """
        import Database from 'better-sqlite3';
        import {migrate} from './dist/storage/migrate.js';
        const db=new Database(process.argv[1]);
        migrate(db);
        db.exec("INSERT INTO poll_checkpoints VALUES('vk','314','123',4)");
        db.close();
    """, str(source))

    def transfer(action):
        file = source if action in ('export', 'release') else gateway
        run('dist/gateway/transfer.js', action, str(file), str(bundle), '314', '73')

    def manage(role, control=None, start=False):
        args = [role, environments[role], str(root/role/'init'), not start, control]
        out = run('--input-type=module', '-e', """
            import {prepare} from './ops/stack/runtime/installation.mjs';
            const result=prepare(...JSON.parse(process.argv[1]));
            if (!result.ready && !result.complete()) process.exit(1);
            console.log(JSON.stringify(result));
        """, json.dumps(args))
        return json.loads(out)

    transfer('export')
    transfer('import')
    volumes = {role: manage(role)['volume'] for role in operator.targets}
    sources = {'bot-base': str(old), 'bot-name': source.name}
    operator.inputs = lambda *_: sources
    state = stage/'transition.json'
    order = ['openclaw', 'cabinet', 'penek', 'gateway']
    state.write_text(json.dumps({
        'source': {'previous': sources, 'project': 'stand', 'group': '314', 'peer': '73'},
        'id': identity, 'done': order, 'phase': 'prepared', 'volumes': volumes, 'released': []
    }))
    interruptions = [] if started else ['verify', *order, 'retire-cabinet']

    def interrupt(step):
        if interruptions and interruptions[0] == step:
            interruptions.pop(0)
            raise InterruptedError(step)

    class LocalInstallation:
        project = 'stand'
        cfg = {'services': {r: {'network_mode': 'none', 'environment': e} for r, e in environments.items()}}

        def __init__(self, _config):
            pass

        def container(self, _role):
            return None

        def volumes(self, role, create=False):
            assert not create
            return {key: key for key in operator.targets[role]}

        def register(self, role, names, control):
            result = manage(role, control)
            if control['action'] == 'release':
                interrupt(role)
            if control['action'] == 'retire':
                interrupt('retire-' + role)
            return result

        def helper(self, role, command, mounts):
            assert command[1] == 'dist/gateway/transfer.js'
            transfer(command[2])
            interrupt(command[2])

    operator.Installation = LocalInstallation

    def transition(mode):
        operator.transition(None, 'old', stage, mode)

    def resume(mode):
        while True:
            try:
                transition(mode)
                break
            except InterruptedError:
                assert query(source, 'SELECT token IS NOT NULL FROM queue_lease') == (1,)
                if mode == 'activate':
                    assert not bundle.exists()
                    assert query(gateway, 'SELECT ready,received,position FROM gateway_stream') == (1, 0, '123')
        transition(mode)

    resume('activate')
    assert json.loads(state.read_text())['released'] == order
    if started:
        manage(started, start=True)
        if started == 'cabinet':
            query(cabinet, 'DELETE FROM sessions')
        # Совершенно новый процесс видит ту же отметку даже без истории контейнеров.
        manage(started, start=True)
        try:
            transition('rollback')
        except subprocess.CalledProcessError:
            assert query(source, 'SELECT token IS NOT NULL FROM queue_lease') == (1,)
            assert query(gateway, 'SELECT received FROM gateway_stream') == (0,)
            assert query(cabinet, 'SELECT count(*) FROM sessions') == (int(started != 'cabinet'),)
            return
        raise AssertionError('Открыт автоматический возврат после запуска ' + started)
    resume('rollback')
    assert not interruptions
    assert query(source, 'SELECT token FROM queue_lease') == (None,)
    assert query(gateway, 'SELECT ready,received FROM gateway_stream') == (0, 0)
    assert all((root/role/'init/.transition-retired').is_file() for role in order)


if __name__ == '__main__':
    os.umask(0o077)
    operator.docker = unexpected
    for launched in (None, *operator.targets):
        with tempfile.TemporaryDirectory() as directory:
            simulate(Path(directory), launched)
            print(launched or 'без запуска', '— проверено')
