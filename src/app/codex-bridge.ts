import { once } from 'node:events';
import { chmod, lstat } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { dirname } from 'node:path';
import type {
  CodexBridge,
  CodexNotification,
  CodexRequest,
  CodexResponse,
} from '../contracts/codex-bridge';
import { removeStaleSocket } from './unix-socket';

export type * from '../contracts/codex-bridge';

const label = (s: unknown): s is string =>
  typeof s === 'string' && /^[\p{L}\p{N} ._-]{1,64}$/u.test(s) && !!s.trim();
const key = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(s);
const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;
function reply(m: Record<string, unknown>): m is Record<string, unknown> & CodexNotification {
  return (
    key(m.id) &&
    key(m.thread) &&
    typeof m.title === 'string' &&
    m.title.length <= 80 &&
    !/[\r\n[\]]/.test(m.title) &&
    typeof m.text === 'string' &&
    m.text.length > 0 &&
    m.text.length <= 32000 &&
    (m.question === undefined || key(m.question))
  );
}
function valid(req: CodexRequest) {
  return (
    key(req.id) &&
    key(req.epoch) &&
    [req.community, req.peer, req.cmid].every(positive) &&
    req.text.length <= 32000 &&
    (!req.thread || key(req.thread)) &&
    (!req.question || (req.thread && key(req.question))) &&
    (!req.project || (!req.thread && label(req.project))) &&
    (!req.files ||
      (req.files.length <= 10 &&
        req.files.reduce((n, file) => n + Buffer.byteLength(file.data, 'base64'), 0) <=
          16 * 1024 * 1024))
  );
}

export async function openCodexBridge(
  socketPath: string,
  callbacks: {
    linkedEpoch: () => string | null;
    identity?: { community: number; peer: number };
    notify: (epoch: string, note: CodexNotification) => Promise<boolean>;
  },
): Promise<CodexBridge> {
  const dir = await lstat(dirname(socketPath));
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o077)
    throw Error('codex_private_directory_required');
  await removeStaleSocket(socketPath);
  let active: Socket | undefined;
  let projects: string[] = [];
  let epoch: string | null = null;
  const pending = new Map<string, (r: CodexResponse) => void>();
  const ready = () =>
    !!active &&
    !active.destroyed &&
    !!epoch &&
    epoch === callbacks.linkedEpoch() &&
    projects.length > 0;
  const server = createServer((socket) => {
    if (active) return socket.destroy();
    active = socket;
    let rest = '';
    const send = (m: unknown) => {
      if (!socket.destroyed) socket.write(JSON.stringify(m) + '\n');
    };
    const hello = () => {
      const current = callbacks.linkedEpoch();
      if (epoch !== current) {
        epoch = current;
        projects = [];
        for (const finish of pending.values()) finish({ kind: 'unconfirmed' });
      }
      send({
        kind: 'link',
        epoch,
        ...(callbacks.identity && { version: 1, ...callbacks.identity }),
      });
    };
    hello();
    const timer = setInterval(hello, 5000);
    socket.setTimeout(16000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clearInterval(timer);
      active = undefined;
      projects = [];
      epoch = null;
      for (const finish of pending.values()) finish({ kind: 'unconfirmed' });
    });
    const receive = (m: Record<string, unknown>) => {
      if (!epoch || m.epoch !== epoch || epoch !== callbacks.linkedEpoch()) return;
      const list = m.projects;
      if (m.kind === 'ready') {
        const identity = callbacks.identity;
        if (
          identity &&
          (m.version !== 1 || m.community !== identity.community || m.peer !== identity.peer)
        )
          return socket.destroy();
        if (
          !Array.isArray(list) ||
          list.length > 64 ||
          !list.every(label) ||
          new Set(list).size !== list.length
        )
          return socket.destroy();
        projects = list;
      } else if (m.kind === 'notification' && ready() && reply(m)) {
        const { id, thread, title, text, question } = m;
        const bound = epoch;
        callbacks
          .notify(bound, { id, thread, title, text, ...(question ? { question } : {}) })
          .catch(() => false)
          .then((ok) => send({ kind: 'ack', epoch: bound, id, ok }))
          .catch(() => socket.destroy());
      } else if (key(m.id)) {
        const finish = pending.get(m.id);
        if (!finish) return;
        if (m.kind === 'reply' && reply(m))
          finish({ kind: 'reply', thread: m.thread, title: m.title, text: m.text });
        else if (
          m.kind === 'project' &&
          Array.isArray(list) &&
          list.length > 0 &&
          list.every((p) => projects.includes(p))
        )
          finish({ kind: 'project', projects: list });
        else if (m.kind === 'closed' || m.kind === 'unavailable') finish({ kind: m.kind });
        else finish({ kind: 'unconfirmed' });
      }
    };
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      rest += chunk;
      const lines = rest.split('\n');
      rest = lines.pop()!;
      if (rest.length > 256000) return socket.destroy();
      try {
        for (const line of lines) {
          if (line.length > 256000) return socket.destroy();
          receive(JSON.parse(line));
        }
      } catch {
        socket.destroy();
      }
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  try {
    await chmod(socketPath, 0o600);
  } catch (error) {
    active?.destroy();
    server.close();
    throw error;
  }
  return {
    ready,
    projects: () => (ready() ? [...projects] : []),
    close: async () => {
      active?.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
    async submit(request, signal) {
      const socket = active;
      if (!socket || !ready() || signal.aborted || request.epoch !== epoch || !valid(request))
        return { kind: 'unavailable' };
      if (pending.has(request.id)) return { kind: 'unconfirmed' };
      // Вход для ответа на вопрос уже начатого хода не занимает обычная работа.
      if (pending.size >= (request.question ? 32 : 31)) return { kind: 'unavailable' };
      if (!request.thread && !request.project && projects.length !== 1)
        return { kind: 'project', projects: [...projects] };
      if (request.project && !projects.includes(request.project)) return { kind: 'closed' };
      return new Promise<CodexResponse>((resolve) => {
        const cancel = () => finish({ kind: 'unconfirmed' });
        const timer = setTimeout(cancel, 300000);
        const finish = (result: CodexResponse) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          pending.delete(request.id);
          resolve(epoch === callbacks.linkedEpoch() ? result : { kind: 'unconfirmed' });
        };
        signal.addEventListener('abort', cancel, { once: true });
        pending.set(request.id, finish);
        socket.write(JSON.stringify({ ...request, kind: 'request' }) + '\n');
      });
    },
  };
}
