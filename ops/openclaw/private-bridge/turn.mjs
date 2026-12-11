import { Buffer } from 'node:buffer';
import { mkdir, open, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { constants } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const uncertain =
  'OpenClaw был прерван во время этого обращения. Его результат не подтверждён. Повторное выполнение не запускалось.';
const mediaDirective = /^\s*MEDIA:\s*(.+?)\s*$/u;
const turnTimeoutMs = 600_000;
const types = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.wav': 'audio/wav',
};
function filename(raw) {
  return (
    Array.from(basename(String(raw)), (c) => (c < ' ' || '/\\'.includes(c) ? '_' : c))
      .join('')
      .slice(0, 120)
      .replace(/^\.+/u, '') || 'attachment'
  );
}
async function replyFiles(text, directory) {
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
      const f = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const s = await f.stat();
        if (
          !s.isFile() ||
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
        total += bytes.length;
        files.push({
          name: basename(target),
          type: types[extname(target).toLowerCase()] ?? 'application/octet-stream',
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
export function turnProcessor(stateDir, workspace, runtime) {
  const db = new DatabaseSync(join(stateDir, 'vk-private-delivery.sqlite'));
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, run TEXT, reply TEXT, created INTEGER NOT NULL)',
  );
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
  async function process(item, signal) {
    if (
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(item.epoch) ||
      !Number.isSafeInteger(item.cmid) ||
      item.cmid < 1
    )
      throw Error('invalid_event');
    const id = item.epoch + '/' + item.cmid;
    const marker = '[VK ' + id + ']';
    const sessionKey = 'agent:main:vk-owner-' + item.epoch;
    const directory = join(workspace, '.vk-private', item.epoch, String(item.cmid));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await realpath(directory)) !== directory) throw Error('invalid_directory');
    let row = db.prepare('SELECT * FROM turns WHERE id=?').get(id);
    if (row?.reply) return JSON.parse(row.reply);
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
          flag: constants.O_CREAT | constants.O_TRUNC | constants.O_WRONLY | constants.O_NOFOLLOW,
        });
        paths.push(path);
      }
      signal.throwIfAborted();
      const message = [
        marker,
        item.text,
        ...(item.notes ?? []),
        ...paths.map((p) => 'Вложение VK: ' + p),
      ]
        .filter(Boolean)
        .join('\n');
      db.prepare('INSERT INTO turns(id,created) VALUES(?,?)').run(id, Date.now());
      const run = await runtime.run({
        sessionKey,
        idempotencyKey: 'vk-' + item.epoch + '-' + item.cmid,
        message,
        deliver: false,
        assertCurrent: () => signal.throwIfAborted(),
        extraSystemPrompt:
          'Ты отвечаешь владельцу в его личке VK. Для отправки файла создай его в ' +
          directory +
          ' и выведи отдельную строку MEDIA: с полным путём. У прикреплённых файлов есть локальные пути. Служебную метку VK не нужно повторять.',
      });
      db.prepare('UPDATE turns SET run=? WHERE id=?').run(run.runId, id);
      row = db.prepare('SELECT * FROM turns WHERE id=?').get(id);
    }
    if (!text && row?.run) {
      const result = await runtime.waitForRun({ runId: row.run, timeoutMs: 15000 });
      signal.throwIfAborted();
      const canWait = Date.now() - row.created < turnTimeoutMs;
      if (result.terminalReply?.disposition === 'visible') {
        text = result.terminalReply.text;
        if (text && (await readdir(directory)).length) {
          // Квитанция Gateway содержит видимый текст. Указания об отправке файлов остаются в истории.
          const recorded = await historical(sessionKey, marker).catch(() => '');
          signal.throwIfAborted();
          if (!recorded && canWait) throw Error('still_running');
          text = recorded
            ? includeRecordedFiles(text, recorded)
            : text + '\nOpenClaw не смог проверить вложения этого ответа.';
        }
      }
      if (!text) text = await historical(sessionKey, marker);
      if (!text && (result.status === 'pending' || result.status === 'timeout') && canWait)
        throw Error('still_running');
      if (!text)
        text =
          result.status === 'ok' ? 'OpenClaw завершил обращение без текстового ответа.' : uncertain;
    }
    if (!text) text = (await historical(sessionKey, marker)) || uncertain;
    const reply = await replyFiles(text, directory);
    if (!reply.text && !reply.files.length)
      reply.text = 'OpenClaw завершил обращение без текстового ответа.';
    db.prepare(
      'INSERT INTO turns(id,created,reply) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET reply=excluded.reply',
    ).run(id, Date.now(), JSON.stringify(reply));
    return reply;
  }
  return { process, close: () => db.close() };
}
