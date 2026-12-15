import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { binding } from './jobs.mjs';

const fileLimit = 8 * 1024 * 1024;
const totalLimit = 16 * 1024 * 1024;
const mime = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.md': 'text/plain',
  '.csv': 'text/csv',
  '.wav': 'audio/wav',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const parts = {
  '.pptx': 'ppt/presentation.xml',
  '.docx': 'word/document.xml',
  '.xlsx': 'xl/workbook.xml',
};
function check(value) {
  if (!value) throw Error('invalid_material');
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function materialType(name, bytes) {
  check(
    typeof name === 'string' &&
      name.length > 0 &&
      name.length <= 160 &&
      name === basename(name) &&
      !name.startsWith('.') &&
      Array.from(name).every((c) => c >= ' ' && c !== '\\'),
  );
  check(bytes.length > 0 && bytes.length <= fileLimit);
  const ext = extname(name).toLowerCase();
  check(Object.hasOwn(mime, ext));
  if (ext === '.pdf')
    check(bytes.subarray(0, 5).toString() === '%PDF-' && bytes.subarray(-1024).includes('%%EOF'));
  else if (Object.hasOwn(parts, ext))
    check(
      bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])) &&
        bytes.includes('[Content_Types].xml') &&
        bytes.includes(parts[ext]) &&
        bytes.includes(Buffer.from([80, 75, 5, 6])),
    );
  else if (ext === '.png')
    check(
      bytes.length >= 45 &&
        bytes.readUInt32BE(0) === 0x89504e47 &&
        bytes.toString('ascii', 12, 16) === 'IHDR' &&
        bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND',
    );
  else if (ext === '.jpg' || ext === '.jpeg')
    check(
      bytes.length >= 12 &&
        bytes.readUInt16BE(0) === 0xffd8 &&
        bytes.readUInt16BE(bytes.length - 2) === 0xffd9,
    );
  else if (ext === '.wav')
    check(
      bytes.length > 44 &&
        bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.toString('ascii', 8, 12) === 'WAVE' &&
        bytes.readUInt32LE(4) === bytes.length - 8 &&
        bytes.readUInt16LE(20) === 1 &&
        bytes.readUInt32LE(24) === 24000,
    );
  else {
    check(!bytes.includes(0));
    const text = new globalThis.TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (ext === '.json') JSON.parse(text);
  }
  return mime[ext];
}
async function readChecked(root, entry) {
  const path = join(root, '.vk-private', entry.epoch, String(entry.cmid), entry.local);
  check(
    basename(path) === entry.local &&
      dirname(path) === join(root, '.vk-private', entry.epoch, String(entry.cmid)) &&
      (await realpath(path)) === path,
  );
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    check(
      info.isFile() &&
        info.nlink === 1 &&
        info.size === entry.size &&
        info.size > 0 &&
        info.size <= fileLimit,
    );
    const bytes = Buffer.alloc(info.size);
    for (let offset = 0; offset < bytes.length;) {
      const part = await file.read(bytes, offset, bytes.length - offset, offset);
      check(part.bytesRead > 0);
      offset += part.bytesRead;
    }
    check(
      digest(bytes) === entry.digest &&
        materialType(entry.name, bytes) === entry.type &&
        (await realpath(path)) === path,
    );
    return { name: entry.name, type: entry.type, data: bytes.toString('base64') };
  } finally {
    await file.close();
  }
}

export function materialStore(db, workspace, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS bridge_materials(
    version INTEGER PRIMARY KEY, community INTEGER NOT NULL,owner INTEGER NOT NULL, peer INTEGER NOT NULL,
    epoch TEXT NOT NULL,cmid INTEGER NOT NULL,ordinal INTEGER NOT NULL,local TEXT NOT NULL,name TEXT NOT NULL,type TEXT NOT NULL,
    size INTEGER NOT NULL,digest TEXT NOT NULL,stamp INTEGER NOT NULL,origin TEXT NOT NULL,
    UNIQUE(epoch,cmid,local,digest)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS bridge_material_scope ON bridge_materials(community,owner,peer,epoch,stamp);
  CREATE TABLE IF NOT EXISTS bridge_choices(
    epoch TEXT NOT NULL,cmid INTEGER NOT NULL,ordinal INTEGER NOT NULL,material INTEGER NOT NULL,
    shown INTEGER,expires INTEGER NOT NULL,requested INTEGER NOT NULL,PRIMARY KEY(epoch,cmid,ordinal)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS bridge_file_order(epoch TEXT NOT NULL,cmid INTEGER NOT NULL,positions TEXT NOT NULL,PRIMARY KEY(epoch,cmid)) STRICT;
  CREATE TABLE IF NOT EXISTS bridge_resends(epoch TEXT NOT NULL,cmid INTEGER NOT NULL,material INTEGER NOT NULL,PRIMARY KEY(epoch,cmid)) STRICT;`);
  const scope = 'community=? AND owner=? AND peer=? AND epoch=?';
  function record(item, origin, ordinal, local, file) {
    const bytes = Buffer.from(file.data, 'base64');
    const type = materialType(file.name, bytes);
    check(basename(local) === local && item.cmid > 0 && Number.isSafeInteger(item.cmid));
    db.prepare(
      `INSERT OR IGNORE INTO bridge_materials(community,owner,peer,epoch,cmid,ordinal,local,name,type,size,digest,stamp,origin)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      ...binding(item),
      item.cmid,
      ordinal,
      local,
      file.name,
      type,
      bytes.length,
      digest(bytes),
      now(),
      origin,
    );
  }
  function delivered(item, messageId, ordinals) {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return;
    const order = db
      .prepare('SELECT positions FROM bridge_file_order WHERE epoch=? AND cmid=?')
      .get(item.epoch, item.cmid);
    const positions = order && JSON.parse(order.positions);
    for (const ordinal of ordinals ?? []) {
      const position = positions ? positions[ordinal - 1] : ordinal;
      if (!Number.isSafeInteger(position) || position < 1) continue;
      db.prepare(
        `UPDATE bridge_materials SET origin='delivered' WHERE ${scope} AND cmid=? AND origin='ready' AND ordinal=?`,
      ).run(...binding(item), item.cmid, position);
    }
    db.prepare('UPDATE bridge_choices SET shown=? WHERE epoch=? AND cmid=? AND shown IS NULL').run(
      messageId,
      item.epoch,
      item.cmid,
    );
  }
  function find(item, query) {
    let start = 0,
      end = now();
    if (/вчера|сегодня/iu.test(query)) {
      start = Math.floor(end / 86400000) * 86400000 - (/вчера/iu.test(query) ? 86400000 : 0);
      end = start + 86400000 - 1;
    }
    const terms = query
      .toLowerCase()
      .replaceAll('ё', 'е')
      .replace(
        /(?:найди|покажи|пришли|отправь|верни|документ[а-я]*|файл[а-я]*|снова|еще раз|вчера[а-я]*|сегодня[а-я]*|версии|пожалуйста|повторно)/gu,
        ' ',
      )
      .split(/[^\p{L}\p{N}]+/u)
      .filter(
        (word) => word.length >= 2 && !['ее', 'его', 'их', 'мне', 'из', 'для', 'по'].includes(word),
      )
      .map((word) => word.replace(/(?:ую|ой|ая|а|у|ы)$/u, ''));
    const entries = db
      .prepare(
        `SELECT * FROM bridge_materials WHERE ${scope} AND origin IN ('received','delivered') AND stamp BETWEEN ? AND ? ORDER BY stamp DESC,version DESC`,
      )
      .iterate(...binding(item), start, end);
    const selected = [];
    for (const entry of entries) {
      const title = entry.name.toLowerCase().replaceAll('ё', 'е');
      if (!terms.every((term) => title.includes(term))) continue;
      selected.push(entry);
      if (selected.length === 10) break;
    }
    return selected;
  }
  const unavailable = { text: 'Файл недоступен или изменился. Не отправил.', files: [] };
  async function resend(item, version) {
    const entry = db
      .prepare(
        `SELECT * FROM bridge_materials WHERE ${scope} AND version=? AND origin IN ('received','delivered')`,
      )
      .get(...binding(item), version);
    if (!entry) return unavailable;
    try {
      const file = await readChecked(workspace, entry);
      db.prepare('INSERT OR IGNORE INTO bridge_resends VALUES(?,?,?)').run(
        item.epoch,
        item.cmid,
        version,
      );
      return { text: 'Повторная отправка файла «' + file.name + '».', files: [file] };
    } catch {
      return unavailable;
    }
  }
  function handles(item, text) {
    return (
      !!(
        item.replyTo &&
        db
          .prepare('SELECT 1 FROM bridge_choices WHERE epoch=? AND shown=?')
          .get(item.epoch, item.replyTo)
      ) ||
      /^(?:найди|покажи|пришли|отправь|верни)\s+.*(?:файл|документ|смет|\.\w{2,4}|вчера|повторно|ещ[её] раз|снова)/iu.test(
        text,
      )
    );
  }
  async function select(item, text) {
    binding(item);
    if (item.replyTo) {
      const choice = /^(?:(пришли|отправь)\s+)?([1-9]|10)$/u.exec(text);
      if (!choice) return { text: 'Ответьте «Пришли 2» на список файлов.', files: [] };
      const match = db
        .prepare(
          'SELECT * FROM bridge_choices WHERE epoch=? AND shown=? AND ordinal=? AND expires>?',
        )
        .get(item.epoch, item.replyTo, Number(choice[2]), now());
      if (!match || (!choice[1] && !match.requested))
        return { text: 'Для выдачи нужен актуальный список и просьба прислать файл.', files: [] };
      return resend(item, match.material);
    }
    const selection = find(item, text);
    if (!selection.length) return { text: 'В этой привязке подходящих материалов нет.', files: [] };
    const requested = /(пришли|отправь|верни)/iu.test(text);
    if (requested && selection.length === 1) return resend(item, selection[0].version);
    const rows = selection.map((entry, index) => {
      db.prepare('INSERT OR IGNORE INTO bridge_choices VALUES(?,?,?,?,NULL,?,?)').run(
        item.epoch,
        item.cmid,
        index + 1,
        entry.version,
        Math.min(item.acceptedAt + 600000, now() + 600000),
        Number(requested),
      );
      return (
        index +
        1 +
        '. ' +
        entry.name +
        ' · ' +
        entry.type.split('/')[0] +
        ' · ' +
        new Date(entry.stamp).toISOString().slice(0, 16).replace('T', ' ') +
        ' UTC · задание №' +
        entry.cmid
      );
    });
    return {
      text: rows.join('\n') + '\nДля отправки ответьте на этот список, например «Пришли 2».',
      files: [],
    };
  }
  async function verify(item, reply) {
    if (!reply.files.length) return reply;
    const resendId = db
      .prepare('SELECT material FROM bridge_resends WHERE epoch=? AND cmid=?')
      .get(item.epoch, item.cmid);
    const approved = [],
      positions = [];
    let bytes = 0;
    const missing = [];
    for (const [index, file] of reply.files.entries()) {
      try {
        const entry = resendId
          ? db
              .prepare(
                `SELECT * FROM bridge_materials WHERE ${scope} AND version=? AND origin IN ('received','delivered')`,
              )
              .get(...binding(item), resendId.material)
          : db
              .prepare(
                `SELECT * FROM bridge_materials WHERE ${scope} AND cmid=? AND ordinal=? AND origin='ready'`,
              )
              .get(...binding(item), item.cmid, index + 1);
        check(
          entry &&
            entry.name === file.name &&
            approved.length < 10 &&
            bytes + entry.size <= totalLimit,
        );
        const current = await readChecked(workspace, entry);
        check(current.data === file.data);
        approved.push(current);
        positions.push(index + 1);
        bytes += entry.size;
      } catch {
        missing.push(file.name);
      }
    }
    db.prepare('INSERT OR IGNORE INTO bridge_file_order VALUES(?,?,?)').run(
      item.epoch,
      item.cmid,
      JSON.stringify(positions),
    );
    return {
      text: [reply.text, ...missing.map((name) => 'Не удалось передать «' + name + '».')].join(
        '\n',
      ),
      files: approved,
    };
  }
  return { record, delivered, handles, select, find, verify };
}
