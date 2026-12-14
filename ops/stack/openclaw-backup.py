"""Остановка и обслуживание только выделенного профиля OpenClaw."""
from pathlib import Path
import fcntl
import os
import shutil
import subprocess
import sys
import tempfile
import time

from volumes import Installation, check, run


def backup(env_file, action, target, *, handoff=None):
    installation=Installation(env_file)
    service='openclaw'
    active=installation.container(service)
    check(action in ('create','restore'))
    source=Path('ops/openclaw/migration')
    if action=='restore':
        check(not active and target.is_file() and not target.is_symlink(),
              'Для восстановления нужен архив и остановленное пустое назначение.')
    else:
        target.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='oc-volume-',dir='/tmp') as folder:
        tmp=Path(folder)
        tools=tmp/'tools'
        tools.mkdir()
        for name in ['volume-profile.py','layout.py','recovery.py']:
            shutil.copyfile(source/name,tools/name)
        try:
            if active:
                run('docker','stop','-t','65',active)
            names=installation.volumes(service,create=(action=='restore'))
            mounts=[(tools,'/tools',True),(tmp,'/transfer',False),
                    (names['openclaw-init'],'/init',True)]
            for key,dst in [('state','state'),('workspace','workspace'),('config','live')]:
                mounts.append((names['openclaw-'+key],'/profile/'+dst,False))
            archive=tmp/'snapshot.tar.gz'
            if action=='restore':
                shutil.copyfile(target,archive)
            command=['python3','-B','/tools/volume-profile.py',action]
            if handoff is not None:
                command.append(handoff)
            installation.helper(service,command,mounts)
            if action=='restore':
                installation.register(service,names)
            else:
                final=target/('sqlite-'+time.strftime('%Y%m%dT%H%M%S',time.gmtime())+'Z-'+tmp.name[-8:]+'.tar.gz')
                with tempfile.NamedTemporaryFile(dir=target,delete=False) as out:
                    with archive.open('rb') as src:
                        shutil.copyfileobj(src,out)
                    out.flush()
                    os.fsync(out.fileno())
                try:
                    os.link(out.name,final)
                finally:
                    os.unlink(out.name)
                print(final)
        finally:
            if active:
                run('docker','start',active)


if __name__=='__main__':
    os.umask(0o077)
    try:
        config=Path(sys.argv[1]).resolve(strict=True)
        with config.open('rb') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            backup(config,sys.argv[2],Path(sys.argv[3]).absolute())
    except (OSError,ValueError,KeyError,subprocess.CalledProcessError):
        sys.exit('OpenClaw — проверьте проект, состояние томов и целостность копии.')
