"""Проверка назначения перед обслуживанием остановленных именованных томов."""
import json
import os
from pathlib import Path
import subprocess


def check(ok, reason='Проверьте владельца и назначение томов.'):
    if not ok:
        raise ValueError(reason)


def run(*args, output=False, cwd=None):
    proc = subprocess.run(args, text=True, cwd=cwd, check=True,
                          stdout=subprocess.PIPE if output else subprocess.DEVNULL)
    if output:
        return proc.stdout.strip()


def docker(*args):
    return run('docker', *args, output=True)


targets = {
    'openclaw': {'openclaw-state': '/home/node/.openclaw', 'openclaw-workspace': '/workspace',
                 'openclaw-config': '/run/awesome-owner-live'},
    'penek': {'penek-data': '/var/lib/penek/data', 'penek-documents': '/var/lib/penek/documents'},
    'cabinet': {'cabinet-data': '/var/lib/penek-cabinet'},
    'gateway': {'gateway-data': '/var/lib/gateway/data'},
}
for role in targets:
    targets[role][role+'-init'] = '/var/lib/stack-init'


class Installation:
    def __init__(self, env_file):
        check(not any(os.environ.get(key) for key in ('COMPOSE_FILE', 'COMPOSE_ENV_FILES', 'COMPOSE_PROJECT_NAME')),
              'Укажите имя проекта в файле установки, без переменных оболочки.')
        self.compose = ['docker', 'compose', '--env-file', str(env_file), '-f', 'compose.yaml']
        self.cfg = json.loads(run(*self.compose, 'config', '--format', 'json', output=True))
        self.project = self.cfg['name']
        check(set(self.cfg['services']) == set(targets), 'Ожидались сервисы штатной установки.')
        self.images = {}
        for service, paths in targets.items():
            definition = self.cfg['services'][service]
            check(definition['environment']['STACK_INSTALLATION_ID'] == self.project)
            self.images[service] = definition.get('image', self.project+'-'+service)
            for key, dst in paths.items():
                sources = [m for m in definition['volumes'] if m['target'] == dst]
                entry = self.cfg['volumes'][key]
                check(len(sources)==1 and sources[0]['type']=='volume' and sources[0]['source']==key
                      and not entry.get('external') and entry['name']==self.project+'_'+key)

    def container(self, service):
        active = run(*self.compose, 'ps', '--status', 'running', '-q', service, output=True)
        if not active:
            return None
        record, = json.loads(docker('inspect', active))
        labels = record['Config']['Labels']
        check(labels['com.docker.compose.service']==service and
              labels['com.docker.compose.project']==self.project)
        mounts={m['Destination']:m for m in record['Mounts']}
        for name, dst in targets[service].items():
            check(mounts[dst].get('Name')==self.project+'_'+name)
        return active

    def volumes(self, service, *, create=False):
        paths = targets[service]
        names = {key:self.project+'_'+key for key in paths}
        found = set(docker('volume','ls','--filter','label=com.docker.compose.project='+self.project,
                           '--format','{{.Name}}').splitlines())
        # Создание разрешено только для нового назначения. Тома другого проекта
        # или неполный набор не дополняются пустыми хранилищами.
        if create and not found.intersection(names.values()):
            for name in names.values():
                check(not docker('volume','ls','--filter','name=^'+name+'$','--format','{{.Name}}'))
            run(*self.compose,'create','--no-build','--pull','never','--no-recreate',service)
        for key, name in names.items():
            volume, = json.loads(docker('volume','inspect',name))
            labels = volume['Labels']
            check(volume['Driver']=='local' and not volume.get('Options') and
                  labels['com.docker.compose.project']==self.project and
                  labels['com.docker.compose.volume']==key)
            check(not docker('ps','-q','--filter','volume='+name),'Том занят, остановите его потребителей.')
        return names

    def helper(self, service, args, mounts, env=None, *, output=False):
        image = docker('image','inspect','--format','{{.Id}}',self.images[service])
        command = ['docker','run','--pull','never','--rm','--user','1000:1000','--network','none',
                   '--read-only','--security-opt','no-new-privileges:true','--cap-drop','ALL',
                   '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777']
        for src, dst, readonly in mounts:
            src=str(src)
            check(',' not in src)
            kind='bind' if src.startswith('/') else 'volume'
            command.extend(['--mount',f'type={kind},source={src},target={dst}'+(',readonly' if readonly else '')])
        for key,value in (env or {}).items():
            command.extend(['--env', key+'='+value])
        return run(*command, '--entrypoint',args[0], image, *args[1:], output=output)

    def register(self, role, names, control=None):
        allowed = {'STACK_INSTALLATION_ID','BOT_OWNER_ID','VK_GROUP_ID','OPENCLAW_STATE_DIR','OPENCLAW_CONFIG_PATH',
                   'DOCUMENT_WORKSPACE_DIR','DATABASE_PATH','WEB_AUTH_DATABASE_PATH'}
        env = {key:value for key,value in self.cfg['services'][role]['environment'].items() if key in allowed}
        # Даже при readOnly SQLite может создать -shm и -wal рядом с БД.
        # Рабочие документы и конфигурация для сверки не требуют записи.
        database = 'openclaw-state' if role == 'openclaw' else role+'-data'
        mounts = [(names[key],dst, bool(control) and key not in (database,role+'-init'))
                  for key,dst in targets[role].items()]
        script = """
        import {prepare} from '/opt/stack/installation.mjs';
        const result=prepare(process.argv[1],process.env,'/var/lib/stack-init',true,JSON.parse(process.argv[2]));
        if(!result.ready && !result.complete())process.exit(1);
        console.log(JSON.stringify({volume:result.volume,state:result.state}));
        """
        output = self.helper(role,['node','--input-type=module','-e',script,role,json.dumps(control)],
                             mounts,env,output=True)
        return json.loads(output)
