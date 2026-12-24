"""Одноразовая передача состояния. До activate у нового состава нет приёма."""
import fcntl
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
from uuid import uuid4

from volumes import Installation, check, docker, targets

sys.path.insert(0, str(Path('ops/openclaw/migration').resolve()))
from recovery import create as archive_profile


def legacy(project, role):
    ids = docker('ps','-aq','--filter','label=com.docker.compose.project='+project,
                 '--filter','label=com.docker.compose.service='+role,
                 '--filter','label=com.docker.compose.oneoff=False').splitlines()
    check(len(ids)==1,'Не найден единственный прежний контейнер '+role+'.')
    item, = json.loads(docker('inspect',ids[0]))
    check(item['State']['Status']=='exited' and not item['State']['Running'],
          'Сначала остановите прежний '+role+'.')
    mounts = {m['Destination']:Path(m['Source']) for m in item['Mounts'] if m['Type']=='bind'}
    env = dict(v.split('=',1) for v in item['Config']['Env'] if '=' in v)
    return item['Id'],mounts,env


def folder(mounts, path):
    directory=mounts[path]
    check(directory.resolve()==directory and directory.is_dir() and
          directory.stat().st_uid==1000 and not (directory.stat().st_mode&0o077))
    return directory


def inputs(old, stack):
    check(re.fullmatch(r'[a-z0-9][a-z0-9_-]*',old) and old!=stack.project)
    data={}
    for role in ('bot','cabinet','openclaw'):
        item,mounts,env=legacy(old,role)
        data[role]=item
        if role=='openclaw':
            for key,dst in targets[role].items():
                if not key.endswith('-init'):
                    data[key]=folder(mounts,dst)
            profile=data['openclaw-state'].parent
            check(data['openclaw-workspace']==profile/'workspace' and
                  data['openclaw-state']==profile/'state' and data['openclaw-config']==profile/'live')
        else:
            penek=role=='bot'
            options=stack.cfg['services']['penek' if penek else 'cabinet']['environment']
            check(env['BOT_OWNER_ID']==options['BOT_OWNER_ID'])
            if penek:
                check(env['VK_GROUP_ID']==options['VK_GROUP_ID'])
                data['documents']=folder(mounts,'/var/lib/penek/documents')
            path=Path(env['DATABASE_PATH' if penek else 'WEB_AUTH_DATABASE_PATH'])
            check(re.fullmatch(r'[a-zA-Z0-9_.-]+',path.name))
            data[role+'-base']=folder(mounts,str(path.parent))
            data[role+'-name']=path.name
    return data


def transition(config, old, work, mode):
    stack=Installation(config)
    # Копирование прежнего комплекта не должно начинаться при ошибке допуска.
    # Изолированный опыт с network_mode=none не подключает сетей Linux.
    if mode in ('prepare','activate') and not all(
            s.get('network_mode')=='none' for s in stack.cfg['services'].values()):
        subprocess.run(['node','--input-type=module','-e',"""
          import {readFileSync} from 'node:fs';
          import {checkCompose} from './ops/stack/network/installation.mjs';
          import {checkAdmissions} from './ops/stack/network/operator.mjs';
          import {bootId} from './ops/stack/runtime/network-admission.mjs';
          const model=JSON.parse(readFileSync(0,'utf8'));
          const site={project:model.name,prefix:model.services.gateway.environment.STACK_NETWORK_PREFIX};
          checkCompose(site,model);
          checkAdmissions(site,bootId());
        """],input=json.dumps(stack.cfg),text=True,check=True)
    check(work.is_absolute() and work.resolve()==work)
    work.mkdir(mode=0o700,exist_ok=True)
    check(work.stat().st_uid==1000 and not work.stat().st_mode&0o077)
    state=work/'transition.json'
    sources=inputs(old,stack)
    for role in targets:
        check(not stack.container(role),'До завершения перехода остановите новый состав.')
    for path in sources.values():
        if isinstance(path,Path):
            check(path!=work and work not in path.parents and path not in work.parents)
    gateway=stack.cfg['services']['gateway']['environment']
    group,peer=gateway['VK_GROUP_ID'],gateway['BOT_OWNER_ID'].removeprefix('vk:')
    check(group.isdigit() and peer.isdigit())
    binding={'previous':sources,'project':stack.project,'group':group,'peer':peer}
    binding=json.loads(json.dumps(binding,default=str))
    def save():
        tmp=work/'.state'
        with tmp.open('w') as out:
            json.dump(record,out)
            out.flush()
            os.fsync(out.fileno())
        tmp.replace(state)
        fd=os.open(work,os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    if state.exists():
        check(not state.is_symlink())
        record=json.loads(state.read_text())
        check(record['source']==binding,'Вызов относится к другой установке.')
    else:
        check(mode=='prepare' and not any(work.iterdir()),'Нужен новый закрытый каталог перехода.')
        record={'source':binding,'id':str(uuid4()),'done':[],'phase':'copying','volumes':{},'released':[]}
        save()
    phase=record['phase']
    if mode=='rollback' and phase=='retired':
        return
    check((mode=='prepare' and phase in ('copying','prepared')) or
          (mode=='activate' and phase in ('prepared','activating','active')) or
          (mode=='rollback' and phase in ('prepared','activating','active','retiring')))
    check('volumes' in record and 'released' in record,
          'История томов перехода неизвестна. Требуется отдельная сверка.')
    # В перемещении личного маршрута есть два разных процесса. Старому доступна
    # только исходная БД, новому только том шлюза. Между ними — сверяемый пакет.
    channel=work/'channel'
    channel.mkdir(mode=0o700,exist_ok=True)
    copy=work/'copy.mjs'
    shutil.copyfile('ops/stack/copy.mjs',copy)
    def copy_database(role):
        is_bot=role in ('penek','check')
        key='bot' if is_bot else 'cabinet'
        service='penek' if is_bot else 'cabinet'
        mounts=[(copy,'/opt/awesome-bot-app/copy.mjs',True),
                (sources[key+'-base'],'/source',not is_bot)]
        if role!='check':
            mounts.append((volumes[service][service+'-data'],'/target',False))
            if is_bot:
                mounts.extend([(sources['documents'],'/old-documents',True),
                               (volumes[service]['penek-documents'],'/documents',False)])
        days=stack.cfg['services']['penek']['environment']['MESSAGE_RETENTION_DAYS']
        stack.helper(service,['node','copy.mjs',role,sources[key+'-name']],mounts,
                     {'MESSAGE_RETENTION_DAYS':days})
    def transfer(action):
        prior=action in ('export','release')
        parent=sources['bot-base'] if prior else volumes['gateway']['gateway-data']
        db=sources['bot-name'] if prior else 'gateway.sqlite'
        stack.helper('penek' if prior else 'gateway',['node','dist/gateway/transfer.js',action,'/store/'+db,
                                '/channel/routes.json',group,peer],
                     [(parent,'/store',False),(channel,'/channel',False)])
    def control(role, action):
        expected=record['volumes'][role]
        result=stack.register(role,volumes[role],{'id':record['id'],'volume':expected,'action':action})
        check(result['volume']==expected)
        return result['state']
    def hold(role):
        init=volumes[role][role+'-init']
        destinations=[name for name in targets[role] if name not in (role+'-init','openclaw-config')]
        # Неполный старый комплект с пропавшим init нельзя выдать за новое назначение.
        mounts=[(init,'/init',False)]+[(volumes[role][name],'/part/'+name,True) for name in destinations]
        code="""
        import {existsSync,readdirSync,readFileSync,writeFileSync,openSync,fsyncSync,closeSync} from 'node:fs';
        const [id]=process.argv.slice(1), p='/init/.transition';
        const prior=existsSync(p);
        if(prior && readFileSync(p,'utf8')!==id)process.exit(1);
        if(!prior){
          if(readdirSync('/init').length || readdirSync('/part').some(d=>readdirSync('/part/'+d).length))
            process.exit(1);
          writeFileSync(p,id,{flag:'wx',mode:0o600,flush:true});
        }
        const fd=openSync('/init','r');
        fsyncSync(fd);
        closeSync(fd);
        """
        stack.helper(role,['node','--input-type=module','-e',code,record['id']],mounts)
    if phase=='copying':
        copy_database('check')
    volumes={r:stack.volumes(r,create=phase=='copying') for r in targets}
    if mode=='prepare':
        for role in targets:
            if phase=='prepared':
                check(control(role,'inspect')=='held')
            else:
                hold(role)
        if phase=='prepared':
            return
        for role in ('openclaw','cabinet','gateway','penek'):
            if role in record['done']:
                continue
            if role=='openclaw':
                archive=work/'profile.tar.gz'
                if not archive.exists():
                    partial=work/('profile-'+str(uuid4())+'.part')
                    archive_profile(sources['openclaw-state'].parent,partial)
                    partial.rename(archive)
                backup=runpy.run_path('ops/stack/openclaw-backup.py')['backup']
                backup(config,'restore',archive,handoff=record['id'])
            elif role=='gateway':
                transfer('export')
                transfer('import')
            else:
                copy_database(role)
            registered=stack.register(role,volumes[role])
            check(registered['state']=='held' and registered['volume'])
            record['volumes'][role]=registered['volume']
            record['done'].append(role)
            save()
        record['phase']='prepared'
    elif mode=='activate':
        order=['openclaw','cabinet','penek','gateway']
        opened=record['released']
        check(opened==order[:len(opened)] and (phase!='active' or opened==order))
        for index,role in enumerate(order):
            status=control(role,'inspect')
            # Между открытием и записью на диске может отстать только один шаг.
            check(status==('open' if index<len(opened) else 'held') or
                  (phase=='activating' and index==len(opened) and status=='open'))
        if phase=='prepared':
            record['phase']='activating'
            save()
        transfer('verify')
        # Сначала сверка всех ролей и пакета. Шлюз открывается последним.
        for role in order[len(opened):]:
            check(control(role,'release')=='open')
            opened.append(role)
            save()
        record['phase']='active'
    else:
        # Сначала убедиться, что ни одна роль не начинала работу. При гонке
        # переименование внутри тома оставит право только одному процессу.
        if phase!='retiring':
            for role in targets:
                control(role,'inspect')
            record['phase']='retiring'
            save()
        for role in ('gateway','penek','cabinet','openclaw'):
            check(control(role,'retire')=='retired')
        transfer('rollback')
        transfer('release')
        record['phase']='retired'
    save()


if __name__=='__main__':
    os.umask(0o077)
    try:
        with Path(sys.argv[1]).open('rb') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            transition(Path(sys.argv[1]),sys.argv[2],Path(sys.argv[3]),sys.argv[4])
        print('Этап перехода подтверждён. Состав и таймер оператор меняет отдельно.')
    except ValueError as error:
        sys.exit(str(error))
    except (OSError,KeyError,IndexError,subprocess.CalledProcessError):
        sys.exit('Переход остановлен. Проверьте исходный комплект, права и состояние получателей.')
