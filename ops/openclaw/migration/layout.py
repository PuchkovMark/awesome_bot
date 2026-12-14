"""Read-only inventory of an offline installation, without directory or session names."""
import json
from pathlib import Path
import sqlite3
import sys


def classify(file, expected):
    if not file.is_file() or file.is_symlink():
        raise ValueError('Нет ожидаемой базы')
    db = sqlite3.connect(file.resolve().as_uri()+'?mode=ro', uri=True)
    try:
        names = {r[0] for r in db.execute("select name from sqlite_schema where type='table'")}
        if 'openclaw_engine_anchor' in names:
            rows = db.execute('select engine, schema, store_id from openclaw_engine_anchor').fetchall()
            if len(rows) != 1 or rows[0][0] != 'postgres' or not rows[0][1] or not rows[0][2] or expected in names:
                raise ValueError('Неизвестная привязка')
            return 'postgres'
        if expected not in names or db.execute('pragma integrity_check').fetchall()!=[('ok',)]:
            raise ValueError('Неизвестное или повреждённое хранилище')
        return 'sqlite'
    finally:
        db.close()


def inspect_layout(root):
    if not root.exists() or (root.is_dir() and not any(root.iterdir())):
        return 'fresh'
    state, live = root/'state', root/'live'
    if any(p.is_symlink() or not p.is_dir() for p in [root,state,live,root/'workspace']):
        raise ValueError('Нужен полный комплект')
    if any(p.exists() for p in [root/'.incomplete',state/'.restore-in-progress',state/'.first-start',state/'.owner-restore-pending']):
        raise ValueError('Установка не завершена')
    active=live/'openclaw.json'
    cfg=json.loads((state/'openclaw.json').read_bytes())
    if active.exists() and json.loads(active.read_bytes())!=cfg:
        raise ValueError('Настройки расходятся')
    engines={cfg.get('database',{}).get('engine'),classify(state/'state/openclaw.sqlite','agent_databases')}
    agents = sorted(state.glob('agents/*/agent/openclaw-agent.sqlite'))
    layout=live/'layout.json'
    if not agents and not (layout.exists() and json.loads(layout.read_bytes()).get('initiallyEmpty')):
        raise ValueError('Нет базы агента')
    if engines=={'sqlite'}:
        db=sqlite3.connect((state/'state/openclaw.sqlite').resolve().as_uri()+'?mode=ro',uri=True)
        try:
            known={r[0] for r in db.execute('select agent_id from agent_databases')}
        finally:
            db.close()
        if not known.issubset({a.parents[1].name for a in agents}):raise ValueError('Потеряна база агента')
    for agent in agents:
        engines.add(classify(agent,'transcript_events'))
    layout = live/'layout.json'
    if layout.exists():
        saved=json.loads(layout.read_bytes())
        if not set(saved['agents']).issubset({a.parents[1].name for a in agents}):
            raise ValueError('Потерян агент')
        for key,file in [('delivery','vk-private-delivery.sqlite'),('credentials','client/credentials.sqlite')]:
            if saved[key] and not (state/file).is_file():
                raise ValueError('Потеряно локальное состояние')
    return engines.pop() if len(engines)==1 else 'mixed'


if __name__=='__main__':
    try:
        kind=inspect_layout(Path(sys.argv[1]))
        if len(sys.argv)>2 and kind!=sys.argv[2]:
            raise ValueError('Не тот движок')
        print(kind)
    except Exception:
        sys.exit('Неполный или повреждённый комплект. Сверьте исходные данные до запуска.')
