const ttl = 600_000;
const labels = ['PPTX', 'PDF', 'Оба'];
const lifecycle = {
  waiting: 'нужен выбор формата',
  queued: 'ожидает запуска',
  starting: 'запуск запрошен',
  running: 'выполняется',
  stopping: 'остановка запрошена',
  stopped: 'остановлено',
  ready: 'готово, доставка не подтверждена',
  done: 'доставлено',
  unknown: 'результат неизвестен',
  expired: 'срок истёк, остановка не подтверждена',
};
export const stoppedText = (run) =>
  run
    ? 'Выполнение остановлено. Уже выполненные действия сохранены.'
    : 'Задание снято до начала работы.';
const terminal = ['done', 'expired', 'stopped', 'unknown'];
const idOf = (item) => item.epoch + '/' + item.cmid;
export function binding(item) {
  if (
    !Number.isSafeInteger(item.community) ||
    item.community < 1 ||
    !Number.isSafeInteger(item.peer) ||
    item.peer < 1 ||
    item.peer >= 2_000_000_000 ||
    item.owner !== item.peer ||
    typeof item.epoch !== 'string' ||
    !/^[0-9a-f]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(item.epoch)
  )
    throw Error('invalid_binding');
  return [item.community, item.owner, item.peer, item.epoch];
}

export function jobRegistry(db, runtime, clock = () => globalThis.performance.now()) {
  // Старые turns не доказывают принадлежность привязке и не импортируются.
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS bridge_jobs(
      id TEXT PRIMARY KEY,community INTEGER NOT NULL,owner INTEGER NOT NULL,peer INTEGER NOT NULL,
      epoch TEXT NOT NULL,cmid INTEGER NOT NULL,accepted INTEGER NOT NULL,deadline INTEGER NOT NULL,
      state TEXT NOT NULL,run TEXT,question INTEGER,answer INTEGER,posted TEXT,kind TEXT NOT NULL,
      input TEXT,reply TEXT,delivery INTEGER,
      UNIQUE(community,owner,peer,epoch,cmid)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS jobs_scope ON bridge_jobs(community,owner,peer,epoch,state,cmid);
    CREATE TABLE IF NOT EXISTS bridge_control_receipts(
      event TEXT PRIMARY KEY,job TEXT NOT NULL REFERENCES bridge_jobs(id),stamp INTEGER NOT NULL
    ) STRICT;
    COMMIT;`);
  const epochStart = Date.now() - clock();
  const now = () => Math.trunc(epochStart + clock());
  const scope = 'community=? AND owner=? AND peer=? AND epoch=?';
  function expire(identity) {
    db.prepare(
      `UPDATE bridge_jobs SET state='expired',input=NULL WHERE ${scope}
     AND deadline<=? AND state NOT IN ('stopped','done','unknown','expired')`,
    ).run(...binding(identity), now());
  }
  function get(item) {
    expire(item);
    return db
      .prepare(`SELECT * FROM bridge_jobs WHERE ${scope} AND cmid=?`)
      .get(...binding(item), item.cmid);
  }
  function list(identity) {
    expire(identity);
    return db
      .prepare(
        `SELECT id,cmid,state,question,deadline,answer,accepted,posted,run,kind,
          CASE WHEN state='ready' THEN json_array_length(reply,'$.files') ELSE 0 END AS files FROM bridge_jobs WHERE ${scope} AND kind='job' AND state NOT IN ('stopped','done','unknown','expired') ORDER BY cmid`,
      )
      .all(...binding(identity));
  }
  function register(item, kind = 'job', question = false) {
    const scope = binding(item);
    if (
      !Number.isSafeInteger(item.cmid) ||
      item.cmid < 1 ||
      !Number.isSafeInteger(item.acceptedAt) ||
      item.acceptedAt <= 0 ||
      !Number.isFinite(item.remainingMs) ||
      item.remainingMs <= 0 ||
      item.remainingMs > ttl
    )
      throw Error('invalid_job');
    const deadline = Math.floor(Math.min(item.acceptedAt + ttl, now() + item.remainingMs));
    const id = idOf(item);
    db.prepare(
      `INSERT OR IGNORE INTO bridge_jobs(id,community,owner,peer,epoch,cmid,accepted,deadline,state,kind,input)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      ...scope,
      item.cmid,
      item.acceptedAt,
      deadline,
      question ? 'waiting' : 'queued',
      // Квитанция привязки и уведомление о пропавшем сообщении не задания.
      item.kind === 'pair' || item.kind === 'missing' ? 'service' : kind,
      JSON.stringify(item),
    );
    const saved = get(item);
    if (!saved || saved.accepted !== item.acceptedAt) throw Error('binding_mismatch');
    return saved;
  }
  function question(item, cmid) {
    const row = get(item);
    if (!row || row.state !== 'waiting' || !Number.isSafeInteger(cmid) || cmid < 1) return false;
    return (
      db
        .prepare(
          "UPDATE bridge_jobs SET question=? WHERE id=? AND question IS NULL AND state='waiting'",
        )
        .run(cmid, row.id).changes === 1
    );
  }
  function choose(identity, event) {
    if (
      !Number.isSafeInteger(event.messageId) ||
      event.messageId < 1 ||
      !Number.isInteger(event.index) ||
      !labels[event.index - 1] ||
      event.version !== 1 ||
      typeof event.id !== 'string' ||
      !event.id ||
      event.id.length > 128
    )
      return false;
    expire(identity);
    const row = db
      .prepare(
        `SELECT * FROM bridge_jobs WHERE ${scope} AND question=? AND state='waiting' AND deadline>?`,
      )
      .get(...binding(identity), event.messageId, now());
    if (!row) return false;
    db.exec('BEGIN IMMEDIATE');
    try {
      const seen = db
        .prepare('INSERT OR IGNORE INTO bridge_control_receipts VALUES(?,?,?)')
        .run(identity.epoch + '/' + event.id, row.id, now());
      const changed =
        seen.changes === 1 &&
        db
          .prepare(
            "UPDATE bridge_jobs SET answer=?, state='queued' WHERE id=? AND state='waiting' AND deadline>?",
          )
          .run(event.index, row.id, now()).changes === 1;
      db.exec('COMMIT');
      return changed;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function status(identity) {
    const jobs = list(identity);
    return jobs.length
      ? jobs
          .map(
            (row) =>
              'Задание №' +
              row.cmid +
              ' — ' +
              (row.files > 0
                ? 'файлы готовы (' + row.files + '), доставка не подтверждена'
                : lifecycle[row.state]) +
              '.',
          )
          .join('\n')
      : 'Нет активных заданий в этой личке.';
  }
  // Фиксируем результат отмены вместе с зависимой квитанцией команды. Даже
  // после остановки между переходом и отправкой публикует только само задание.
  function stop(row, identity, expected) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const at = now();
      const changed =
        db
          .prepare(
            "UPDATE bridge_jobs SET state='stopped',input=NULL WHERE id=? AND state=? AND deadline>?",
          )
          .run(row.id, expected, at).changes === 1;
      if (changed && identity.cmid > row.cmid) {
        const covered = { completedBy: row.cmid, text: stoppedText(row.run) };
        db.prepare(
          "UPDATE bridge_jobs SET state='ready',reply=?,input=NULL WHERE id=? AND kind='control' AND state='queued' AND deadline>?",
        ).run(JSON.stringify(covered), idOf(identity), at);
      }
      db.exec('COMMIT');
      return changed;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  async function cancel(identity, source) {
    const active = list(identity);
    const selected = source === undefined ? active : active.filter((row) => row.cmid === source);
    if (selected.length !== 1)
      return selected.length
        ? 'Ответьте «Отмени» на статус нужного задания.'
        : 'Нет такого активного задания в этой личке.';
    const row = selected[0];
    if (row.state === 'ready') return 'Работа уже завершена. Доставка ещё не подтверждена.';
    if ((row.state === 'waiting' || row.state === 'queued') && stop(row, identity, row.state))
      return stoppedText(row.run);
    if (row.state === 'stopping') return 'Остановка уже запрошена. Результат неизвестен.';
    if (
      !db
        .prepare(
          "UPDATE bridge_jobs SET state='stopping' WHERE id=? AND state IN ('starting','running')",
        )
        .run(row.id).changes
    )
      return 'Остановку подтвердить не удалось.';
    // Прекращение ожидания и обрыв сокета не доказывают остановку запуска.
    if (row.run && typeof runtime.cancelRun === 'function') {
      let timer;
      try {
        const result = await Promise.race([
          runtime.cancelRun({ runId: row.run }),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(undefined), 1500);
          }),
        ]);
        if (
          result?.runId === row.run &&
          result.status === 'cancelled' &&
          stop(row, identity, 'stopping')
        )
          return stoppedText(row.run);
      } catch {
        // Известно лишь то, что остановка была запрошена.
      } finally {
        clearTimeout(timer);
      }
    }
    const state = get({ ...identity, cmid: row.cmid })?.state;
    if (state === 'ready' || state === 'done') return 'Работа уже завершена.';
    return row.run && typeof runtime.cancelRun === 'function'
      ? 'Остановка запрошена. Результат неизвестен.'
      : 'Среда не подтвердила остановку. Работа могла продолжиться.';
  }
  function ready(item, reply) {
    const row = get(item);
    if (!row || terminal.includes(row.state)) return false;
    return (
      db
        .prepare(
          "UPDATE bridge_jobs SET state='ready',reply=?,input=NULL WHERE id=? AND reply IS NULL AND deadline>?",
        )
        .run(JSON.stringify(reply), row.id, now()).changes === 1
    );
  }
  return {
    get,
    list,
    register,
    question,
    choose,
    status,
    cancel,
    ready,
    now,
    claim(item) {
      const row = get(item);
      return (
        !!row &&
        db
          .prepare(
            "UPDATE bridge_jobs SET state='starting' WHERE id=? AND state='queued' AND deadline>?",
          )
          .run(row.id, now()).changes === 1
      );
    },
    started(item, run) {
      const row = get(item);
      if (row && typeof run === 'string' && run)
        db.prepare(
          "UPDATE bridge_jobs SET state=CASE WHEN state='stopping' THEN state ELSE 'running' END,run=? WHERE id=? AND state IN ('starting','stopping')",
        ).run(run, row.id);
    },
    posted(item, stage) {
      const row = get(item);
      if (row) db.prepare('UPDATE bridge_jobs SET posted=? WHERE id=?').run(stage, row.id);
    },
    delivered(item, cmid) {
      const row = get(item);
      if (row)
        db.prepare(
          "UPDATE bridge_jobs SET state='done',input=NULL,reply=NULL,delivery=? WHERE id=? AND state IN ('ready','stopped')",
        ).run(cmid ?? null, row.id);
    },
  };
}
