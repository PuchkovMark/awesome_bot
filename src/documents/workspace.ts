import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { internalFileLimit } from './worker-policy';

export interface DocumentJob {
  chatId: string;
  generation: number;
  jobId: number;
  sourceId: number;
  fingerprint: string;
}

const slots = ['source', 'intermediate', 'result0', 'result1'] as const;
export type DocumentSlot = (typeof slots)[number];
const owned = /^penek-([a-f0-9]{64})\.(?:source|intermediate|result[01]|part-[a-f0-9-]{36})$/u;

function key(job: DocumentJob) {
  const { chatId, generation, jobId, sourceId, fingerprint } = job;
  return createHash('sha256')
    .update(JSON.stringify([chatId, generation, jobId, sourceId, fingerprint]))
    .digest('hex');
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('document_workspace_unavailable');
}

/** Один закреплённый дескриптор каталога. В именах нет пользовательских данных,
 * вложенных каталогов или ссылок на содержимое других заданий. */
export function documentWorkspace(directory: string) {
  check(realpathSync(directory) === resolve(directory));
  const root = openSync(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  const base = '/proc/self/fd/' + root;
  const owner = process.getuid?.();
  const verify = () => {
    const stat = fstatSync(root);
    const current = lstatSync(directory);
    check(
      stat.uid === owner &&
        (stat.mode & 0o777) === 0o700 &&
        stat.ino === current.ino &&
        stat.dev === current.dev &&
        current.isDirectory(),
    );
  };
  try {
    verify();
  } catch (error) {
    closeSync(root);
    throw error;
  }

  function stage(name: string, target: string, bytes: Uint8Array) {
    const temporary = name + '.part-' + randomUUID();
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, target);
      fsyncSync(root);
    } catch (error) {
      if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
      throw error;
    }
  }

  return {
    // Источником доверенных байтов служат повторно проверенное вложение или запись SQLite.
    // При утрате копии воспроизводим её, чужие и незавершённые файлы не выдаём.
    copy(job: DocumentJob, slot: DocumentSlot, expected: Uint8Array) {
      verify();
      check(slots.includes(slot) && expected.byteLength <= internalFileLimit);
      const prefix = base + '/penek-' + key(job);
      const path = prefix + '.' + slot;
      if (!lstatSync(path, { throwIfNoEntry: false })) stage(prefix, path, expected);
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = fstatSync(fd, { bigint: true });
        check(
          before.isFile() &&
            before.nlink === 1n &&
            Number(before.uid) === owner &&
            (before.mode & 0o777n) === 0o600n &&
            before.size === BigInt(expected.byteLength),
        );
        const bytes = Buffer.alloc(expected.byteLength);
        for (let offset = 0; offset < bytes.length;) {
          const read = readSync(fd, bytes, offset, bytes.length - offset, offset);
          check(read > 0);
          offset += read;
        }
        const after = lstatSync(path, { bigint: true });
        check(
          before.ino === after.ino &&
            before.dev === after.dev &&
            before.ctimeNs === after.ctimeNs &&
            bytes.equals(expected),
        );
        verify();
        return bytes;
      } finally {
        closeSync(fd);
      }
    },
    reconcile(live: readonly DocumentJob[]) {
      verify();
      const retained = new Set(live.map(key));
      for (const name of readdirSync(base)) {
        const match = owned.exec(name);
        if (!match) continue;
        const path = base + '/' + name;
        const stat = lstatSync(path, { throwIfNoEntry: false });
        if (!stat || stat.isDirectory()) continue;
        if (
          !retained.has(match[1]!) ||
          name.includes('.part-') ||
          !stat.isFile() ||
          stat.nlink !== 1
        )
          unlinkSync(path);
      }
    },
    close: () => closeSync(root),
  };
}
