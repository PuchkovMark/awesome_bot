"""Сверка остановленных снимков. Не печатает имён файлов, сессий и секретов."""
import sys
import sqlite3
from pathlib import Path
import json
from recovery import inventory, credentials


def logical(path, tables):
    if not path.is_file() or path.is_symlink():
        raise ValueError('Нет локальной базы')
    db=sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)
    try:
        if db.execute('pragma integrity_check').fetchall()!=[('ok',)]: raise ValueError('Нарушена целостность')
        return [sorted(db.execute(f'select * from {t}').fetchall(),key=repr) for t in tables]
    finally:
        db.close()


def compare(original,target):
    files=inventory(original/'workspace')
    if files!=inventory(target/'workspace'):raise ValueError('Дерево файлов, права или содержимое не совпадают')
    before,after=original/'state',target/'state'
    cfg=json.loads((before/'openclaw.json').read_bytes())
    cfg['database']={'engine':'sqlite'}
    cfg.get('mcp',{}).get('servers',{}).pop('ownerwork',None)
    if 'allow' in cfg['tools']:cfg['tools']['allow']=[x for x in cfg['tools']['allow'] if not x.startswith('ownerwork__')]
    for path in [target/'live/openclaw.json',after/'openclaw.json']:
        if cfg!=json.loads(path.read_bytes()):raise ValueError('Неожиданное изменение конфигурации')
    for name,tables in [
        ('vk-private-delivery.sqlite',['turns']),
        ('client/credentials.sqlite',['device_identities','device_auth_tokens','gateway_origin_device_tokens','native_exec_socket_credentials'])
    ]:
        if (before/name).exists() or (after/name).exists():
            if logical(before/name,tables)!=logical(after/name,tables):raise ValueError('Не совпали локальные записи')
    credentials(target)
    print('Настройки, вход, квитанции и права сверены. Файлов:',sum(1 for mode,digest in files.values() if digest))


if __name__=='__main__':
    compare(Path(sys.argv[1]),Path(sys.argv[2]))
