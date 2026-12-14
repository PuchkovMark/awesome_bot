"""Офлайн-архив каталога sqlite/ с проверкой каждой записи до публикации."""
from pathlib import Path
import hashlib
import io
import json
import os
import shutil
import sqlite3
import sys
import tarfile
import tempfile
from layout import inspect_layout

FORMAT = 'awesome-openclaw-sqlite-1'


def sha(file):
    with file.open('rb') as f:
        h=hashlib.sha256()
        for block in iter(lambda:f.read(1024*1024),b''):
            h.update(block)
        return h.hexdigest()


def inventory(root):
    result={}
    for p in sorted(root.rglob('*')):
        if p.is_symlink() or not (p.is_file() or p.is_dir()):
            raise ValueError('Недопустимый тип файла')
        result[p.relative_to(root).as_posix()]=[p.stat().st_mode & 0o777,sha(p) if p.is_file() else None]
    return result


def credentials(root,original=None):
    # Единственный изменяемый реквизит — физическая привязка к проверенному экземпляру.
    path=root/'state/client/credentials.sqlite'
    if not path.exists():
        if original: raise ValueError('Нет учётных данных')
        return None
    shared=root/'state/state/openclaw.sqlite'
    info=shared.stat()
    identity={'path':'./state/openclaw.sqlite','dev':str(info.st_dev),'ino':str(info.st_ino)}
    source=sqlite3.connect(shared.resolve().as_uri()+'?mode=ro',uri=True)
    try:
        created=source.execute("SELECT created_at FROM schema_meta WHERE meta_key='primary'").fetchone()[0]
    finally:
        source.close()
    db=sqlite3.connect(path.resolve().as_uri()+('?mode=rw' if original else '?mode=ro'),uri=True)
    try:
        row=db.execute('SELECT phase, source_store FROM client_credential_migration WHERE version=1').fetchone()
        if not row or row[0]!='complete':
            raise ValueError('Неполная привязка')
        record=json.loads(row[1])
        ref=record.get('source')
        if record.get('sharedFile')!=(original or identity) or (ref and (
            ref.get('kind')!='canonical' or ref.get('engine')!='sqlite' or ref.get('identity')!=identity['path']+':'+str(created))):
            raise ValueError('Подмена пары хранилищ')
        if original:
            with db:
                record['sharedFile']=identity
                db.execute('UPDATE client_credential_migration SET source_store=? WHERE version=1',(json.dumps(record,separators=(',',':')),))
    finally:
        db.close()
    return identity


def create(root,archive):
    if not (root/'live/layout.json').is_file() or inspect_layout(root)!='sqlite':
        raise ValueError('Нужен полный комплект SQLite')
    binding=credentials(root)
    tree=inventory(root)
    manifest=json.dumps({'format':FORMAT,'files':tree,'binding':binding},sort_keys=True).encode()
    with tarfile.open(archive,'x:gz',compresslevel=2,dereference=True) as output:
        item=tarfile.TarInfo('sqlite.json')
        item.size=len(manifest)
        item.mode=0o600
        output.addfile(item,io.BytesIO(manifest))
        for name in tree:
            output.add(root/name,name,recursive=False)
    if tree!=inventory(root): raise ValueError('Источник изменился')


def restore(archive,root):
    if root.exists() or root.is_symlink():raise FileExistsError('Для восстановления нужен новый каталог')
    with tempfile.TemporaryDirectory(dir=root.parent) as work:
        stage=Path(work)/'data'
        stage.mkdir(mode=0o700)
        with tarfile.open(archive,'r:gz') as source:
            first=source.next()
            if not first or first.name!='sqlite.json' or not first.isfile() or first.size>32*1024**2:
                raise ValueError('Для старой копии нужен port.sh или backup-postgres.sh')
            spec=json.load(source.extractfile(first))
            if spec.get('format')!=FORMAT:raise ValueError('Неизвестный формат')
            tree=spec['files']
            for name,(mode,digest) in tree.items():
                item=source.next()
                path=stage/name
                if (not item or item.name!=name or not name or name!=Path(name).as_posix() or
                    Path(name).is_absolute() or '..' in Path(name).parts or item.mode!=mode or mode&~0o777):
                    raise ValueError('Неверный путь или режим')
                if digest is None and item.isdir():
                    path.mkdir(mode=0o700)
                elif digest and item.isfile():
                    with path.open('xb') as dst:
                        shutil.copyfileobj(source.extractfile(item),dst)
                    if sha(path)!=digest:raise ValueError('Контрольная сумма не совпадает')
                else:raise ValueError('Неизвестная запись')
            if source.next():raise ValueError('Лишние записи')
        for name,(mode,_) in reversed(list(tree.items())):
            (stage/name).chmod(mode)
        if inventory(stage)!=tree or inspect_layout(stage)!='sqlite':
            raise ValueError('Неполный комплект')
        credentials(stage,spec['binding'])
        credentials(stage)
        if root.exists() or root.is_symlink():raise FileExistsError()
        stage.rename(root)


if __name__=='__main__':
    os.umask(0o077)
    action,src,dst=sys.argv[1:]
    try:
        {'create':create,'restore':restore}[action](Path(src),Path(dst))
    except Exception as e:
        sys.exit('Отказ при проверке архива SQLite ('+type(e).__name__+'). Исходные каталоги не заменены.')
