import type { ConnectionScope } from '../../contracts';
import type { RecoveryPage } from '../../core/agent-loop/response-recovery';
import type { ContextMessage } from '../../storage/context-types';
import type { Storage } from '../../storage/types';
import type { DocumentReader } from '../../documents/reader';
import type { documentAccess } from '../document-tools';

type FileSource = NonNullable<Awaited<ReturnType<ReturnType<typeof documentAccess>>>>;

export function recoveryReader(options: {
  storage: Storage;
  scope: ConnectionScope;
  current: ContextMessage;
  file: FileSource | undefined;
  reader: DocumentReader | undefined;
  allowed(name: string): Promise<boolean>;
  track(ids: readonly number[], guard: () => boolean, name: string, bytes: number): void;
}) {
  const { storage, scope, current, file, reader } = options;
  const interval = /за\s+(?:последни[ехйю]\s+)?(\d{1,3})\s*(минут|мин\b|час)/iu.exec(current.text);
  const minutes = Number(interval?.[1]) * (interval?.[2]?.startsWith('час') ? 60 : 1);
  const forwards =
    current.forwardedIds?.filter((id): id is number => !!id && id < current.id) ?? [];
  let before: { timestamp: number; id: number } | undefined;
  let cursor = 0,
    offset = 0;
  let contents: string | undefined;
  let verify: ((signal: AbortSignal) => Promise<boolean>) | undefined;
  return {
    async verify(signal: AbortSignal) {
      return !verify || verify(signal);
    },
    async read(bytes: number, signal: AbortSignal): Promise<RecoveryPage | undefined> {
      const lines: string[] = [];
      const ids: number[] = [];
      let used = 0;
      const fit = (line: string) => {
        const cost = Buffer.byteLength(JSON.stringify(line)) + 1;
        if (used + cost > bytes) return false;
        used += cost;
        lines.push(line);
        return true;
      };
      if (minutes > 0 && interval) {
        if (!(await options.allowed('history_period'))) throw Error('denied');
        const source = interval[0].slice(3);
        if (current.id <= 1) return { source, lines, more: false };
        const snapshot = storage.contextMessages.history(scope, {
          kind: 'period',
          cutoffId: current.id - 1,
          from: current.timestamp - minutes * 60000,
          to: current.timestamp + 1,
          limit: 40,
          ...(before && { before }),
        });
        for (const row of snapshot.rows) {
          const line =
            new Date(row.timestamp).toISOString() +
            ' ' +
            (row.authorNumber ? 'u' + row.authorNumber : row.role) +
            ' ' +
            row.text;
          if (!fit(line)) {
            if (lines.length) break;
            if (!fit(line.slice(0, Math.floor(bytes / 8)))) throw Error('limit');
          }
          before = { timestamp: row.timestamp, id: row.id };
          ids.push(row.id);
        }
        options.track(ids, snapshot.countsCurrent, 'history_period', used);
        return { source, lines, more: ids.length < snapshot.found };
      }
      if (forwards.length) {
        for (; cursor < forwards.length; cursor++) {
          const row = await storage.contextMessages.get(scope, forwards[cursor]!);
          if (!row || row.purpose !== 'conversation' || row.chatId !== scope.chatId) continue;
          if (
            !fit(
              cursor +
                1 +
                ' ' +
                (row.authorNumber ? 'u' + row.authorNumber : row.role) +
                ' ' +
                row.text,
            )
          ) {
            if (lines.length) break;
            if (!fit(row.text.slice(0, Math.floor(bytes / 8)))) throw Error('limit');
          }
          ids.push(row.id);
        }
        options.track(ids, () => true, 'forwarded_messages', used);
        return { source: 'пересланные сообщения', lines, more: cursor < forwards.length };
      }
      if (!file || !reader || !(await options.allowed('read_document'))) return;
      if (contents === undefined) {
        const selected = await file.fetch(signal);
        if (selected.kind !== 'found') throw Error('unavailable');
        verify = selected.verify;
        const data = await reader(selected.file, signal);
        if (data.kind !== 'read') throw Error('unreadable');
        contents = data.parts.map((p) => p.location + ' ' + p.text).join('\n');
      }
      let n = Math.min(contents.length - offset, bytes);
      while (
        n > 0 &&
        Buffer.byteLength(JSON.stringify(contents.slice(offset, offset + n))) + 1 > bytes
      )
        n = Math.floor(n * 0.9);
      if (n && /[\uD800-\uDBFF]/u.test(contents[offset + n - 1]!)) n--;
      if (!n || !fit(contents.slice(offset, offset + n))) throw Error('empty');
      offset += n;
      options.track(file.ids, file.current, 'read_document', used);
      return {
        source: 'документ до позиции ' + offset + ' из ' + contents.length,
        lines,
        more: offset < contents.length,
      };
    },
  };
}
