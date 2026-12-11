import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
const { Pool } = pg;
const types = {
  text: 'text',
  integer: 'integer',
  number: 'numeric',
  boolean: 'boolean',
  date: 'date',
  timestamp: 'timestamp with time zone',
};
const namePattern = /^[\p{L}_][\p{L}\p{Nd}_]{0,47}$/u;
function hash(value) {
  const stable = JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash('sha256').update(stable).digest('hex');
}
const check = (ok) => {
  if (!ok) throw Error('invalid_request');
};
function identifier(s) {
  check(typeof s === 'string' && namePattern.test(s) && Buffer.byteLength(s) <= 63);
  return '"' + s + '"';
}
function object(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function exact(obj, keys) {
  check(object(obj) && Object.keys(obj).sort().join(' ') === keys.sort().join(' '));
}
function fields(v) {
  check(object(v) && Object.keys(v).length > 0 && Object.keys(v).length <= 24);
  return Object.entries(v).sort(([a], [b]) => a.localeCompare(b, 'en'));
}
function value(v) {
  check(
    v === null ||
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isFinite(v)) ||
      (typeof v === 'string' && !v.includes('\0') && Buffer.byteLength(v) <= 8192),
  );
  return v;
}
function columns(v) {
  return fields(v).map(([n, t]) => {
    check(n !== 'id' && typeof t === 'string' && Object.hasOwn(types, t));
    return identifier(n) + ' ' + types[t];
  });
}
function entries(v) {
  return fields(v).map(([k, v]) => {
    check(k !== 'id');
    return [identifier(k), value(v)];
  });
}
function recordId(n) {
  check(Number.isSafeInteger(n) && n > 0);
  return n;
}
function operation(p) {
  check(object(p));
  const table = 'work.' + identifier(p.table);
  switch (p.action) {
    case 'create_table':
    case 'add_columns': {
      exact(p, ['action', 'table', 'columns']);
      const definitions = columns(p.columns);
      const sql =
        p.action === 'create_table'
          ? 'CREATE TABLE ' +
            table +
            ' (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, ' +
            definitions.join(', ') +
            ')'
          : 'ALTER TABLE ' + table + ' ' + definitions.map((c) => 'ADD COLUMN ' + c).join(', ');
      return {
        sql,
        args: [],
        title: p.action === 'create_table' ? 'Создать таблицу' : 'Добавить столбцы',
      };
    }
    case 'insert':
    case 'update': {
      exact(
        p,
        p.action === 'insert' ? ['action', 'table', 'values'] : ['action', 'table', 'values', 'id'],
      );
      const pairs = entries(p.values),
        names = pairs.map((a) => a[0]),
        params = pairs.map((_, i) => '$' + (i + 1)),
        args = pairs.map((a) => a[1]);
      const sql =
        p.action === 'insert'
          ? 'INSERT INTO ' +
            table +
            ' (' +
            names.join(',') +
            ') VALUES (' +
            params.join(',') +
            ') RETURNING id'
          : 'UPDATE ' +
            table +
            ' SET ' +
            names.map((k, i) => k + '=' + params[i]).join(',') +
            ' WHERE id=$' +
            (args.length + 1) +
            ' RETURNING id';
      if (p.action === 'update') args.push(recordId(p.id));
      return { sql, args, title: p.action === 'insert' ? 'Добавить запись' : 'Изменить запись' };
    }
    case 'delete':
      exact(p, ['action', 'table', 'id']);
      return {
        sql: 'DELETE FROM ' + table + ' WHERE id=$1 RETURNING id',
        args: [recordId(p.id)],
        title: 'Удалить запись',
      };
    case 'drop_table':
      exact(p, ['action', 'table']);
      return { sql: 'DROP TABLE ' + table, args: [], title: 'Удалить таблицу со всеми записями' };
    default:
      throw Error('invalid_request');
  }
}
export function workPool() {
  return new Pool({
    host: process.env.OWNER_DB_HOST ?? 'postgres',
    port: Number(process.env.OWNER_DB_PORT ?? 5432),
    user: 'owner_work',
    database: process.env.OWNER_DB_NAME ?? 'owner_work',
    password: readFileSync('/run/secrets/owner_db_password', 'utf8').trim(),
    max: 4,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    application_name: 'awesome-owner-work',
  });
}
export function ownerDatabase(pool, catalog, runner) {
  async function transaction(fn, readonly = false) {
    const c = await pool.connect();
    try {
      await c.query(readonly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      await c.query('SET LOCAL search_path TO pg_catalog');
      await c.query("SET LOCAL lock_timeout='2s'");
      const result = await fn(c);
      await c.query('COMMIT');
      return result;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
  const schema = async (c, table) =>
    (
      await c.query(
        "SELECT column_name AS name,data_type AS type,is_nullable AS nullable FROM information_schema.columns WHERE table_schema='work' AND table_name=$1 ORDER BY ordinal_position",
        [table],
      )
    ).rows;
  async function snapshot(c, p, lock = false) {
    const t = identifier(p.table);
    const exists = (await schema(c, p.table)).length > 0;
    if (p.action === 'create_table') {
      if (exists) throw Error('table_exists');
      return 'empty';
    }
    if (!exists) throw Error('missing_table');
    if (lock) await c.query('LOCK TABLE work.' + t + ' IN SHARE ROW EXCLUSIVE MODE');
    const shape = await schema(c, p.table);
    if (p.action === 'update' || p.action === 'delete') {
      const row = (await c.query('SELECT * FROM work.' + t + ' WHERE id=$1', [p.id])).rows[0];
      if (!row) throw Error('missing_row');
      return hash([shape, row]);
    }
    if (p.action === 'drop_table') {
      const state = await c.query(
        'SELECT count(*) AS count, coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0) AS stamp FROM work.' +
          t +
          ' t',
      );
      return hash([shape, state.rows[0]]);
    }
    return hash(shape);
  }
  const descriptor = (id) => {
    const d = catalog.get(id);
    if (!d) throw Error('unknown_server');
    return d;
  };
  async function enabled(c, id) {
    const d = descriptor(id);
    const found = await c.query('SELECT fingerprint FROM control.servers WHERE id=$1', [id]);
    return found.rows[0]?.fingerprint === d.fingerprint;
  }
  async function live(c, p, lock = false) {
    if (p.action !== 'connect_mcp') return snapshot(c, p, lock);
    return descriptor(p.server).fingerprint;
  }
  async function propose(c, id, p) {
    check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/u.test(id) && object(p));
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
    const digest = hash(p);
    const old = (
      await c.query('SELECT digest,state,result FROM control.requests WHERE id=$1', [id])
    ).rows[0];
    if (old) {
      if (old.digest !== digest) throw Error('request_conflict');
      return { id, state: old.state, result: old.result };
    }
    const install = p.action === 'connect_mcp';
    let shown, title;
    if (install) {
      exact(p, ['action', 'server']);
      const d = descriptor(p.server);
      shown = d;
      title = 'Подключить проверенный MCP';
    } else {
      title = operation(p).title;
      shown = p;
    }
    const revision = await live(c, p);
    await c.query(
      'INSERT INTO control.requests(id,digest,operation,snapshot,title,detail,ticket) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id, digest, p, revision, title, JSON.stringify(shown, null, 2), randomUUID()],
    );
    return {
      id,
      state: 'pending',
      title,
      details: shown,
      confirmation: 'Подтвердите один раз или отмените в SSH-терминале владельца.',
    };
  }
  const catalogView = async (c) =>
    Promise.all(
      [...catalog.values()].map(async (d) => {
        const approved = await enabled(c, d.id);
        let connected = false;
        if (approved)
          try {
            await runner('mcp_tools', d, { server: d.id });
            connected = true;
          } catch {
            /* Следующее чтение повторит подключение. */
          }
        return { ...d, approved, connected };
      }),
    );
  return {
    async call(op, a) {
      check(object(a));
      if (op === 'work_propose') {
        exact(a, ['requestId', 'change']);
        return transaction((c) => propose(c, a.requestId, a.change));
      }
      if (op === 'mcp_connect') {
        exact(a, ['requestId', 'server']);
        return transaction((c) =>
          propose(c, a.requestId, { action: 'connect_mcp', server: a.server }),
        );
      }
      return transaction(async (c) => {
        if (op === 'mcp_catalog') {
          exact(a, []);
          return catalogView(c);
        }
        if (op === 'mcp_tools' || op === 'mcp_call') {
          exact(a, op === 'mcp_tools' ? ['server'] : ['server', 'tool', 'arguments']);
          if (!(await enabled(c, a.server))) throw Error('not_approved');
          const d = descriptor(a.server);
          if (op === 'mcp_call')
            check(d.tools.some((t) => t.name === a.tool) && object(a.arguments));
          return runner(op, d, a);
        }
        if (op === 'work_request_status') {
          exact(a, ['requestId']);
          return (
            (
              await c.query('SELECT id,state,result,expires_at FROM control.requests WHERE id=$1', [
                a.requestId,
              ])
            ).rows[0] ?? { state: 'missing' }
          );
        }
        if (op === 'work_tables') {
          exact(a, []);
          return (
            await c.query(
              "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='work' AND table_type='BASE TABLE' ORDER BY table_name",
            )
          ).rows;
        }
        const table = 'work.' + identifier(a.table);
        if (op === 'work_schema') {
          exact(a, ['table']);
          return schema(c, a.table);
        }
        if (op === 'work_rows') {
          check(Object.keys(a).every((k) => ['table', 'limit', 'beforeId'].includes(k)));
          const max = a.limit ?? 10;
          check(Number.isSafeInteger(max) && max >= 1 && max <= 100);
          const before = a.beforeId === undefined ? null : recordId(a.beforeId);
          return (
            await c.query(
              'SELECT * FROM ' +
                table +
                ' WHERE ($1::bigint IS NULL OR id<$1) ORDER BY id DESC LIMIT $2',
              [before, max],
            )
          ).rows;
        }
        throw Error('unknown_operation');
      }, true);
    },
    async operator(op, a) {
      return transaction(async (c) => {
        await c.query(
          "UPDATE control.requests SET state='expired' WHERE state IN('pending','shown') AND expires_at<=now()",
        );
        if (op === 'operator_next') {
          exact(a, []);
          const r = (
            await c.query(
              "SELECT * FROM control.requests WHERE state IN('pending','shown') ORDER BY created_at,id LIMIT 1",
            )
          ).rows[0];
          return {
            card: r
              ? {
                  kind: 'confirm',
                  requestId: r.id,
                  ticket: r.ticket,
                  title: r.title,
                  target: r.operation.table ?? r.operation.server,
                  consequences: r.detail,
                  expiresAt: Date.parse(r.expires_at),
                }
              : null,
          };
        }
        exact(
          a,
          op === 'operator_decide' ? ['requestId', 'ticket', 'decision'] : ['requestId', 'ticket'],
        );
        const r = (
          await c.query('SELECT * FROM control.requests WHERE id=$1 AND ticket=$2 FOR UPDATE', [
            a.requestId,
            a.ticket,
          ])
        ).rows[0];
        if (!r) throw Error('invalid_ticket');
        if (!['pending', 'shown'].includes(r.state)) return { state: r.state, result: r.result };
        if (op === 'operator_shown') {
          await c.query("UPDATE control.requests SET state='shown' WHERE id=$1", [r.id]);
          return { state: 'shown' };
        }
        if (
          op !== 'operator_decide' ||
          r.state !== 'shown' ||
          !['once', 'cancel'].includes(a.decision)
        )
          throw Error('invalid_decision');
        let state = 'cancelled',
          result = null;
        if (a.decision === 'once') {
          const p = r.operation;
          await c.query('SAVEPOINT apply_change');
          try {
            if ((await live(c, p, true)) !== r.snapshot) throw Error('stale');
            if (p.action === 'connect_mcp') {
              const d = descriptor(p.server);
              await runner('mcp_tools', d, { server: d.id });
              await c.query(
                'INSERT INTO control.servers(id,fingerprint,descriptor) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET fingerprint=EXCLUDED.fingerprint,descriptor=EXCLUDED.descriptor,approved_at=now()',
                [d.id, d.fingerprint, d],
              );
              result = { server: d.id, version: d.version };
            } else {
              const q = operation(p),
                written = await c.query(q.sql, q.args);
              result = { table: p.table, rows: written.rows, affected: written.rowCount };
            }
            state = 'applied';
          } catch {
            await c.query('ROLLBACK TO SAVEPOINT apply_change');
            state = 'stale';
          }
        }
        await c.query('UPDATE control.requests SET state=$1,result=$2 WHERE id=$3', [
          state,
          result,
          r.id,
        ]);
        return { state, result };
      });
    },
  };
}
