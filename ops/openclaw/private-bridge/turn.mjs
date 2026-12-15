import { materialStore, materialType } from './materials.mjs';
import { jobRegistry } from './jobs.mjs';
import { Buffer } from 'node:buffer';
import { mkdir, open, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { constants } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const uncertain = 'Не удалось подтвердить результат. Повторно команду не запускал.';
const mediaDirective = /^\s*MEDIA:\s*(.+?)\s*$/u;
const turnTimeoutMs = 600_000;
function filename(raw) {
  return (
    Array.from(basename(String(raw)), (c) => (c < ' ' || '/\\'.includes(c) ? '_' : c))
      .join('')
      .slice(0, 120)
      .replace(/^\.+/u, '') || 'attachment'
  );
}
async function replyFiles(text, directory, item) {
  const files = [];
  let total = 0;
  const lines = [];
  for (const line of text.split('\n')) {
    const match = mediaDirective.exec(line);
    if (!match) {
      lines.push(line);
      continue;
    }
    try {
      if (files.length >= 10) throw Error();
      const target = resolve(directory, match[1]);
      if (dirname(target) !== directory || (await realpath(target)) !== target) throw Error();
      const f = await open(
        target,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const s = await f.stat();
        if (
          !s.isFile() ||
          s.nlink !== 1 ||
          s.size <= 0 ||
          s.size > 8 * 1024 * 1024 ||
          total + s.size > 16 * 1024 * 1024
        )
          throw Error();
        const bytes = Buffer.alloc(s.size);
        let offset = 0;
        while (offset < bytes.length) {
          const r = await f.read(bytes, offset, bytes.length - offset, offset);
          if (!r.bytesRead) throw Error();
          offset += r.bytesRead;
        }
        const type = materialType(basename(target), bytes);
        if (type === 'audio/wav' && !/(?:голос|озвуч)/iu.test(item.text ?? ''))
          throw Error('voice_not_requested');
        total += bytes.length;
        files.push({
          name: basename(target),
          type,
          data: bytes.toString('base64'),
        });
      } finally {
        await f.close();
      }
    } catch {
      lines.push('OpenClaw не смог передать этот файл.');
    }
  }
  return { text: lines.join('\n').trim(), files };
}
function content(message) {
  if (typeof message?.content === 'string') return message.content;
  return Array.isArray(message?.content)
    ? message.content
        .filter((p) => p?.type === 'text')
        .map((p) => p.text)
        .join('\n')
    : '';
}
function includeRecordedFiles(visible, recorded) {
  const paths = new Set();
  for (const line of recorded.split('\n')) {
    const match = mediaDirective.exec(line);
    if (match) paths.add(match[1]);
  }
  for (const line of visible.split('\n')) paths.delete(mediaDirective.exec(line)?.[1]);
  return [visible, ...Array.from(paths, (path) => 'MEDIA: ' + path)].join('\n');
}
const unavailable = 'Не удалось начать выполнение запроса в OpenClaw.';
const expired = Symbol('deadline');

function deadline(remaining, signal) {
  const until = globalThis.performance.now() + remaining;
  const stop = new globalThis.AbortController();
  const current = globalThis.AbortSignal.any([signal, stop.signal]);
  const timer = setTimeout(() => stop.abort(expired), Math.max(0, remaining));
  const timeLeft = () => Math.ceil(until - globalThis.performance.now());
  function check() {
    current.throwIfAborted();
    if (timeLeft() <= 0) throw expired;
  }
  return {
    check,
    timeLeft,
    async wait(work) {
      check();
      const abort = Promise.withResolvers();
      const cancel = () => abort.reject(current.reason);
      current.addEventListener('abort', cancel, { once: true });
      try {
        const result = await Promise.race([work(), abort.promise]);
        check();
        return result;
      } finally {
        current.removeEventListener('abort', cancel);
      }
    },
    close() {
      clearTimeout(timer);
      stop.abort(expired);
    },
  };
}
export function turnProcessor(stateDir, workspace, runtime) {
  const db = new DatabaseSync(join(stateDir, 'vk-private-delivery.sqlite'));
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, run TEXT, reply TEXT, created INTEGER NOT NULL)',
  );
  const jobs = jobRegistry(db, runtime);
  const materials = materialStore(db, workspace, jobs.now);
  async function historical(sessionKey, marker) {
    const { messages } = await runtime.getSessionMessages({ sessionKey, limit: 100 });
    const index = messages.findLastIndex((m) => m.role === 'user' && content(m).includes(marker));
    if (index === -1) return '';
    const portion = messages.slice(index + 1);
    if (portion.some((m) => m.role === 'user')) return '';
    const m = portion.findLast(
      (m) =>
        m.role === 'assistant' &&
        !['toolUse', 'tool_calls', 'error', 'aborted'].includes(m.stopReason) &&
        content(m).trim(),
    );
    return content(m);
  }
  const active = new Map();
  const ends = new Map();
  async function process(item, signal) {
    if (
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(item.epoch) ||
      !Number.isSafeInteger(item.cmid) ||
      item.cmid < 1
    )
      throw Error('invalid_event');
    const id = item.epoch + '/' + item.cmid;
    if (item.community !== undefined) {
      const state = jobs.get(item);
      if (!state || !['queued', 'starting', 'running', 'stopping'].includes(state.state))
        throw Error('inactive_job');
    }
    if (active.has(id)) return active.get(id);
    const task = execute(item, signal, id).finally(() => active.delete(id));
    active.set(id, task);
    return task;
  }
  async function execute(item, signal, id) {
    signal.throwIfAborted();
    const row = db.prepare('SELECT * FROM turns WHERE id=?').get(id);
    if (item.community !== undefined && !row && jobs.get(item)?.state !== 'queued')
      return { text: uncertain, files: [] };
    if (row?.reply) return JSON.parse(row.reply);
    const created = Math.min(row?.created ?? Date.now(), item.acceptedAt ?? Date.now());
    const now = globalThis.performance.now();
    const end =
      ends.get(id) ??
      now +
        Math.min(
          item.remainingMs ?? turnTimeoutMs,
          turnTimeoutMs,
          created + turnTimeoutMs - Date.now(),
        );
    ends.set(id, end);
    const limit = deadline(end - now, signal);
    let reply;
    try {
      reply = await limit.wait(() => perform(item, id, row, created, limit));
    } catch (error) {
      signal.throwIfAborted();
      if (error !== expired && limit.timeLeft() > 0) throw error;
      const started = db.prepare('SELECT 1 FROM turns WHERE id=?').get(id);
      reply = { text: started ? uncertain : unavailable, files: [] };
    } finally {
      limit.close();
    }
    signal.throwIfAborted();
    db.prepare(
      'INSERT INTO turns(id,created,reply) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET reply=excluded.reply WHERE turns.reply IS NULL',
    ).run(id, created, JSON.stringify(reply));
    ends.delete(id);
    return JSON.parse(db.prepare('SELECT reply FROM turns WHERE id=?').get(id).reply);
  }
  async function perform(item, id, row, created, limit) {
    const marker = '[VK ' + id + ']';
    const sessionKey = 'agent:main:vk-owner-' + item.epoch;
    const directory = join(workspace, '.vk-private', item.epoch, String(item.cmid));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await realpath(directory)) !== directory) throw Error('invalid_directory');
    let text;
    if (item.kind === 'pair') text = 'Личка подключена к OpenClaw.';
    else if (item.kind === 'missing')
      text = 'VK сообщил, что исходное сообщение больше недоступно.';
    else if (!row) {
      const paths = [];
      for (const [n, file] of (item.files ?? []).entries()) {
        const path = join(directory, n + 1 + '-' + filename(file.name));
        await writeFile(path, Buffer.from(file.data, 'base64'), {
          mode: 0o600,
          flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
        });
        if (item.community !== undefined) {
          try {
            materials.record(item, 'received', n + 1, basename(path), {
              ...file,
              name: filename(file.name),
            });
          } catch {
            /* Непроверенный формат не включается в повторную выдачу. */
          }
        }
        paths.push(path);
      }
      limit.check();
      const message = [
        marker,
        item.text,
        ...(item.notes ?? []),
        ...paths.map((p) => 'Вложение VK: ' + p),
      ]
        .filter(Boolean)
        .join('\n');
      if (item.community !== undefined && !jobs.claim(item)) throw Error('inactive_job');
      db.prepare('INSERT INTO turns(id,created) VALUES(?,?)').run(id, created);
      const run = await runtime.run({
        sessionKey,
        idempotencyKey: 'vk-' + item.epoch + '-' + item.cmid,
        message,
        deliver: false,
        assertCurrent: limit.check,
        extraSystemPrompt:
          'Ты отвечаешь владельцу в его личке VK. Для отправки файла создай его в ' +
          directory +
          ' и выведи отдельную строку MEDIA: с полным путём. У прикреплённых файлов есть локальные пути. Служебную метку VK не нужно повторять.',
      });
      limit.check();
      db.prepare('UPDATE turns SET run=? WHERE id=?').run(run.runId, id);
      if (item.community !== undefined) jobs.started(item, run.runId);
      row = db.prepare('SELECT * FROM turns WHERE id=?').get(id);
    }
    if (!text && row?.run) {
      const result = await runtime.waitForRun({
        runId: row.run,
        timeoutMs: Math.min(15000, limit.timeLeft()),
      });
      limit.check();
      if (result.terminalReply?.disposition === 'visible') {
        text = result.terminalReply.text;
        if (text && (await readdir(directory)).length) {
          // Квитанция Gateway содержит видимый текст. Указания об отправке файлов остаются в истории.
          limit.check();
          const recorded = await historical(sessionKey, marker).catch(() => '');
          limit.check();
          if (!recorded) throw Error('still_running');
          text = includeRecordedFiles(text, recorded);
        }
      }
      if (!text) text = await historical(sessionKey, marker);
      if (!text && (result.status === 'pending' || result.status === 'timeout'))
        throw Error('still_running');
      if (!text)
        text =
          result.status === 'ok' ? 'OpenClaw завершил обращение без текстового ответа.' : uncertain;
    }
    if (!text) text = (await historical(sessionKey, marker)) || uncertain;
    limit.check();
    const reply = await replyFiles(text, directory, item);
    limit.check();
    if (item.community !== undefined) {
      for (const [index, file] of reply.files.entries())
        materials.record(item, 'ready', index + 1, file.name, file);
    }
    if (!reply.text && !reply.files.length)
      reply.text = 'OpenClaw завершил обращение без текстового ответа.';
    return reply;
  }
  return { jobs, materials, process, close: () => db.close() };
}
