"""Compare logical transcript data, never raw SQLite pages or serialized messages."""
import base64
import ctypes
import ctypes.util
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys


def unpack(payload, compressed, size):
    if compressed is None:
        return json.loads(payload)
    if not size or size > 128 * 1024 * 1024:
        raise ValueError("invalid event length")
    library = ctypes.CDLL(ctypes.util.find_library("zstd"))
    library.ZSTD_decompress.restype = ctypes.c_size_t
    data = ctypes.create_string_buffer(size)
    if library.ZSTD_decompress(data, size, compressed, len(compressed)) != size:
        raise ValueError("failed to unpack event")
    return json.loads(data.raw)


def digest(sessions, events):
    h = hashlib.sha256()
    def include(obj):
        h.update(json.dumps(obj, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode() + b'\n')
    for row in sorted(sessions):
        include(row)
    count = 0
    for sid, seq, created, payload, packed, size in events:
        include([sid, seq, created, unpack(payload, packed, size)])
        count += 1
    return {'sessions': len(sessions), 'events': count, 'sha256': h.hexdigest()}


def sql(pg, statement):
    data = subprocess.check_output(['docker', 'exec', '-u', 'postgres', '-i',
        '-e', 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=30000',
        pg, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-d', 'openclaw'],
        input=(statement + ';').encode())
    return [json.loads(row) for row in data.splitlines()]


def check(engine, state, pg=None):
    paths = sorted(state.glob('agents/*/agent/openclaw-agent.sqlite'))
    if not paths:
        raise RuntimeError('Нет хранилища агента')
    results = []
    for path in [state/'state/openclaw.sqlite', *paths]:
        if path.is_symlink() or not path.is_file():
            raise ValueError('Missing database')
        with sqlite3.connect(path.as_uri()+'?mode=ro', uri=True) as db:
            if db.execute('pragma integrity_check').fetchall() != [('ok',)]:
                raise ValueError('SQLite integrity check failed')
            anchor = db.execute("select 1 from sqlite_schema where name='openclaw_engine_anchor'").fetchone()
            if (engine == 'postgres') != bool(anchor):
                raise ValueError('storage kind mismatch')
            if anchor:
                schema, = db.execute('select schema from openclaw_engine_anchor').fetchone()
                if not re.fullmatch('[a-z][a-z0-9_]{1,62}',schema):
                    raise ValueError('unexpected schema')
                if path not in paths:
                    if sql(pg, f"SELECT count(*) FROM {schema}.agent_databases")[0]!=len(paths):
                        raise ValueError('missing state')
                    continue
                sessions = sql(pg, f"SELECT json_build_array(session_key,current_session_id) FROM {schema}.session_nodes")
                if sql(pg,f"SELECT count(*) FROM {schema}.session_transcript_cold_archives")[0]:
                    raise ValueError("Проверить отдельно архивированные диалоги")
                events = sql(pg, f"""SELECT json_build_array(session_id,seq,created_at,event_json,encode(event_zstd,'base64'),event_utf8_bytes)
                  FROM {schema}.transcript_events ORDER BY session_id COLLATE "C",seq""")
                events = [(sid,seq,t,payload,base64.b64decode(packed) if packed else None,size) for sid,seq,t,payload,packed,size in events]
                index = sql(pg,f"SELECT json_build_array(session_id,message_id,role,text) FROM {schema}.session_transcript_fts")
            else:
                if path not in paths:
                    db.execute("select count(*) from agent_databases").fetchone()
                    continue
                sessions = db.execute("select session_key,current_session_id from session_nodes").fetchall()
                events = db.execute("""select session_id,seq,created_at,event_json,event_zstd,event_utf8_bytes
                        from transcript_events order by session_id,seq""")
                index = db.execute('select session_id,message_id,role,text from session_transcript_fts').fetchall()
                token=next((m.group() for row in index if (m:=re.search(r'[^\W_]{4,}',row[-1]))),None)
                if token and not db.execute('select 1 from session_transcript_fts where session_transcript_fts match ? limit 1',('"'+token+'"',)).fetchone():
                    raise ValueError('Индекс истории не работает')
            result=digest(sessions, events)
            result['search']=hashlib.sha256(json.dumps(sorted(json.dumps(list(row)) for row in index)).encode()).hexdigest()
            result['indexed']=len(index)
            results.append(result)
    return results


if __name__ == '__main__':
    print(json.dumps(check(sys.argv[1], Path(sys.argv[2]).resolve(), *sys.argv[3:]), sort_keys=True))
