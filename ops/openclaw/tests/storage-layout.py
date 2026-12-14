import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'migration'))
from layout import inspect_layout

def base(root):
    for path in ['state/state','state/agents/main/agent','live','workspace']:
        (root/path).mkdir(mode=0o700,parents=True)
    for file in ['state/openclaw.json','live/openclaw.json']:
        (root/file).write_text('{"database":{"engine":"sqlite"}}')
    (root/'live/layout.json').write_text(json.dumps({'agents':['main'],'delivery':True,'credentials':False}))
    (root/'state/vk-private-delivery.sqlite').write_bytes(b'test')
    with sqlite3.connect(root/'state/state/openclaw.sqlite') as db:
        db.executescript("create table agent_databases(agent_id text);insert into agent_databases values('main')")
    with sqlite3.connect(root/'state/agents/main/agent/openclaw-agent.sqlite') as db:
        db.executescript("create table transcript_events(event_json text);insert into transcript_events values('Событие')")

def rejects(fn):
    try:fn()
    except (ValueError,OSError,sqlite3.Error,KeyError,EOFError):return
    raise AssertionError('ожидался отказ')

if __name__=='__main__':
    with TemporaryDirectory() as tmp:
        root=Path(tmp)
        assert inspect_layout(root)=='fresh'
        base(root)
        assert inspect_layout(root)=='sqlite'
        marker=root/'.incomplete'
        marker.touch()
        rejects(lambda:inspect_layout(root))
        marker.unlink()
        (root/'live/openclaw.json').write_text('{}')
        rejects(lambda:inspect_layout(root))
        (root/'live/openclaw.json').write_bytes((root/'state/openclaw.json').read_bytes())
        with sqlite3.connect(root/'state/agents/main/agent/openclaw-agent.sqlite') as db:
            db.executescript("drop table transcript_events;create table openclaw_engine_anchor(engine,schema,store_id);insert into openclaw_engine_anchor values('postgres','other','id')")
        assert inspect_layout(root)=='mixed'
        (root/'state/vk-private-delivery.sqlite').unlink()
        rejects(lambda:inspect_layout(root))
        rejects(lambda:inspect_layout(root/'state/openclaw.json'))
        print('Проверены пустая, смешанная, расходящаяся и неполная установки')
