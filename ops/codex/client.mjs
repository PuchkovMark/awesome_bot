import { connect } from 'node:net';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve, extname } from 'node:path';
import { mkdirSync, lstatSync, realpathSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { registry, positive, privateDir } from './subscriptions.mjs';
import { connectApp } from './protocol.mjs';

function inputFor(data, path) {
  if (!Array.isArray(data.files ?? []) || data.files?.length > 10) throw Error('files');
  let bytes = 0;
  const input = [];
  for (const file of data.files ?? []) {
    if (typeof file.data !== 'string' || typeof file.name !== 'string' || file.name.length > 500)
      throw Error('file');
    const buffer = Buffer.from(file.data, 'base64');
    bytes += buffer.length;
    if (buffer.toString('base64') !== file.data || bytes > 16 * 1024 * 1024) throw Error('bytes');
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
      input.push({ type: 'image', url: 'data:' + file.type + ';base64,' + file.data });
    else {
      const ext = extname(file.name);
      const target = join(path, randomUUID() + (/^\.[a-zA-Z0-9]{1,8}$/.test(ext) ? ext : '.bin'));
      writeFileSync(target, buffer, { mode: 0o600, flag: 'wx' });
      input.push({
        type: 'text',
        text:
          'Вложение VK ' + JSON.stringify(file.name) + ' сохранено для чтения по пути ' + target,
      });
    }
  }
  if (data.text) input.unshift({ type: 'text', text: data.text });
  if (!input.length) throw Error('input');
  return input;
}

export function assistant({ app, store, dir, peer, community, send }) {
  const attached = new Set(),
    questions = new Map(),
    busy = new Set(),
    watching = new Map();
  let epoch = null,
    closed = false;
  const current = (ref) => !closed && epoch && store.get(ref, epoch);
  const notify = (row, text, question, id = randomUUID()) => {
    if (current(row.ref))
      send({
        kind: 'notification',
        id,
        epoch,
        thread: row.ref,
        title: row.title,
        text,
        ...(question ? { question } : {}),
      });
  };
  const listen = ({ method, params: p, id }) => {
    if (!epoch || !p?.threadId) return;
    if (method === 'serverRequest/resolved') {
      for (const [ref, q] of questions)
        if (q.thread === p.threadId && q.id === p.requestId) {
          questions.delete(ref);
          q.done?.();
        }
      return;
    }
    if (
      id === undefined ||
      (!method.endsWith('/requestApproval') && method !== 'item/tool/requestUserInput')
    )
      return;
    const row = store.list(epoch).find((x) => x.thread === p.threadId);
    if (!row || !attached.has(row.ref) || (!row.selected && !watching.has(row.ref))) return;
    if (
      method !== 'item/tool/requestUserInput' ||
      !p.questions?.length ||
      p.questions.some((q) => q.isSecret)
    ) {
      notify(row, 'Нужно решение на компьютере. Откройте этот диалог Codex.');
      return;
    }
    const ref = randomUUID();
    const text = p.questions
      .map(
        (q) =>
          q.question +
          (q.options?.length ? ' (' + q.options.map((o) => o.label).join(' / ') + ')' : ''),
      )
      .join('\n');
    questions.set(ref, {
      id,
      thread: row.thread,
      ref: row.ref,
      items: p.questions,
      turn: p.turnId,
    });
    notify(
      row,
      (text + (p.questions.length > 1 ? '\nОтветьте по одной строке на каждый вопрос.' : '')).slice(
        0,
        32000,
      ),
      ref,
    );
  };
  app.events.on('message', listen);
  async function attach(row) {
    if (attached.has(row.ref)) return true;
    const path = store.project(row.project);
    if (!path || realpathSync(path) !== path) return false;
    const status = await app.call('thread/read', { threadId: row.thread, includeTurns: false });
    if (status.thread.cwd !== path || !current(row.ref)) return false;
    const result = await app.call('thread/resume', { threadId: row.thread, excludeTurns: true });
    if (result.thread.id !== row.thread || result.thread.cwd !== path || !current(row.ref))
      return false;
    attached.add(row.ref);
    return true;
  }
  async function sync(next) {
    if (closed) return;
    if (epoch !== next) {
      attached.clear();
      questions.clear();
      epoch = next;
      store.bind(epoch, peer, community);
    }
    if (!epoch) return;
    const stamp = epoch;
    send({
      kind: 'ready',
      version: 1,
      community,
      peer,
      epoch,
      projects: store.projects().map((p) => p.name),
    });
    for (const row of store.list(epoch)) {
      if (row.selected) await attach(row).catch(() => false);
      if (stamp !== epoch || closed) return;
    }
    for (const ref of attached) if (!current(ref)) attached.delete(ref);
    for (const [id, q] of questions) if (!current(q.ref)) questions.delete(id);
    for (const { id, ref, text } of store.notices()) {
      const row = current(ref);
      if (row?.selected && attached.has(ref)) notify(row, text, null, id);
    }
  }
  async function answer(row, r) {
    const q = questions.get(r.question);
    if (!q || q.ref !== row.ref || q.done || r.files?.length || !r.text.trim())
      return { kind: 'closed' };
    const lines = q.items.length === 1 ? [r.text] : r.text.trim().split(/\r?\n/);
    if (lines.length !== q.items.length) return { kind: 'closed' };
    const answers = Object.fromEntries(q.items.map(({ id }, i) => [id, { answers: [lines[i]] }]));
    const resolved = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('unconfirmed')), 8000);
      q.done = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    app.answer(q.id, { answers });
    await resolved;
    return {
      kind: 'reply',
      thread: row.ref,
      title: row.title,
      text: 'Ответ передан в этот диалог.',
    };
  }
  async function runTurn(row, input) {
    const threadId = row.thread;
    const { thread } = await app.call('thread/read', { threadId, includeTurns: false });
    if (
      !current(row.ref) ||
      thread.cwd !== store.project(row.project) ||
      thread.status.type !== 'idle'
    )
      return { kind: 'closed' };
    const messages = [];
    const watch = (msg) => {
      if (
        msg.params?.threadId === threadId &&
        ['turn/completed', 'item/completed'].includes(msg.method)
      )
        messages.push(msg);
    };
    app.events.on('message', watch);
    watching.set(row.ref, true);
    try {
      const { turn } = await app.call('turn/start', {
        threadId,
        input,
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      });
      const until = Date.now() + 240000;
      while (Date.now() < until && current(row.ref)) {
        const end = messages.find(
          (m) => m.method === 'turn/completed' && m.params.turn.id === turn.id,
        );
        if (end) {
          const message = messages.findLast(
            (m) =>
              m.method === 'item/completed' &&
              m.params.turnId === turn.id &&
              m.params.item.type === 'agentMessage' &&
              m.params.item.phase !== 'commentary',
          );
          if (end.params.turn.status !== 'completed' || !message?.params.item.text) break;
          return {
            kind: 'reply',
            thread: row.ref,
            title: row.title,
            text: message.params.item.text.slice(0, 32000),
          };
        }
        await delay(80);
      }
      return { kind: 'unconfirmed' };
    } finally {
      watching.delete(row.ref);
      app.events.off('message', watch);
    }
  }
  async function request(r) {
    if (
      closed ||
      !epoch ||
      r.kind !== 'request' ||
      r.peer !== peer ||
      r.community !== community ||
      !positive(r.cmid) ||
      r.id !== 'vk:' + community + ':' + peer + ':' + r.cmid ||
      r.epoch !== epoch ||
      typeof r.text !== 'string' ||
      r.text.length > 32000 ||
      (r.thread && r.project) ||
      (r.question && !r.thread)
    )
      return { kind: 'closed' };
    let row = r.thread ? current(r.thread) : null;
    if (r.thread && !row) return { kind: 'closed' };
    if (!row && !r.project)
      return { kind: 'project', projects: store.projects().map((p) => p.name) };
    const path = store.project(row?.project ?? r.project);
    if (!path || path !== realpathSync(path)) return { kind: 'closed' };
    if (!store.claim(r.id)) return { kind: 'unconfirmed' };
    const temp = join(dir, randomUUID());
    let lock;
    try {
      if (r.question) return await answer(row, r);
      if (row && busy.has(row.ref)) return { kind: 'closed' };
      mkdirSync(temp, { mode: 0o700 });
      const input = inputFor(r, temp);
      if (!row) {
        const result = await app.call('thread/start', {
          cwd: path,
          approvalPolicy: 'never',
          sandbox: 'read-only',
        });
        if (
          closed ||
          epoch !== r.epoch ||
          result.thread.cwd !== path ||
          store.project(r.project) !== path
        )
          return { kind: 'unconfirmed' };
        row = store.choose(result.thread.id, r.project, r.project, epoch, false);
        attached.add(row.ref);
      }
      lock = row.ref;
      busy.add(lock);
      if (!(await attach(row))) return { kind: 'closed' };
      const result = await runTurn(row, input);
      if (result.kind === 'reply') store.finish(r.id);
      return result;
    } catch {
      return { kind: 'unconfirmed' };
    } finally {
      if (lock) busy.delete(lock);
      rmSync(temp, { recursive: true, force: true });
    }
  }
  return {
    request,
    sync,
    close() {
      closed = true;
      questions.clear();
      app.events.off('message', listen);
    },
  };
}

export async function run({ store, dir, path, appPath, peer, community }) {
  if (!positive(peer) || !positive(community) || realpathSync(dirname(path)) === realpathSync(dir))
    throw Error('configuration');
  privateDir(dirname(path));
  const stat = lstatSync(path);
  if (!stat.isSocket() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('message_socket_required');
  const app = await connectApp(appPath);
  const socket = connect(path);
  const send = (message) => {
    if (!socket.destroyed) socket.write(JSON.stringify(message) + '\n');
  };
  const handler = assistant({ app, store, dir, peer, community, send });
  app.events.on('disconnected', () => socket.destroy());
  socket.on('error', () => socket.destroy());
  socket.setTimeout(18000, () => socket.destroy());
  socket.setEncoding('utf8');
  let rest = '';
  const active = new Set();
  const start = (promise) => {
    active.add(promise);
    promise.catch(() => socket.destroy()).finally(() => active.delete(promise));
  };
  socket.on('data', (data) => {
    rest += data;
    const lines = rest.split('\n');
    rest = lines.pop();
    if (rest.length > 26 * 1024 * 1024) return socket.destroy();
    try {
      for (const line of lines) {
        if (line.length > 26 * 1024 * 1024 || active.size > 32) return socket.destroy();
        const r = JSON.parse(line);
        if (
          r.kind === 'link' &&
          r.version !== undefined &&
          (r.version !== 1 || r.community !== community || r.peer !== peer)
        )
          return socket.destroy();
        if (
          r.kind === 'link' &&
          (r.epoch === null ||
            (typeof r.epoch === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(r.epoch)))
        )
          start(handler.sync(r.epoch));
        else if (r.kind === 'request')
          start(handler.request(r).then((result) => send({ ...result, id: r.id, epoch: r.epoch })));
        else if (r.kind === 'ack' && r.ok && store.current()?.epoch === r.epoch) store.ack(r.id);
      }
    } catch {
      socket.destroy();
    }
  });
  await new Promise((resolve) => {
    socket.once('close', resolve);
  });
  handler.close();
  app.close();
  await Promise.allSettled(active);
}

async function main() {
  process.umask(0o077);
  const [dir, action, ...args] = process.argv.slice(2);
  const store = registry(resolve(dir));
  try {
    if (action === 'run') {
      const [path, appPath, peer, community] = args;
      for (;;) {
        try {
          await run({
            store,
            dir: resolve(dir),
            path,
            appPath,
            peer: Number(peer),
            community: Number(community),
          });
        } catch {
          process.stderr.write('Канал недоступен. Проверьте параметры и права.\n');
        }
        await delay(5000);
      }
    }
    if (action === 'project') return store.addProject(...args);
    if (action === 'remove-project') return store.removeProject(args[0]);
    if (action === 'revoke') return store.revoke(args[0]);
    if (action === 'send') return store.send(args[0], readFileSync(0, 'utf8').trim());
    const epoch = store.current()?.epoch;
    if (!epoch) throw Error('missing_link');
    if (action === 'select') {
      const [project, thread, title] = args;
      console.log(store.choose(thread, project, title, epoch).ref);
    } else if (action === 'list') {
      for (const row of store.list(epoch))
        console.log(row.ref, row.project, row.title, row.selected ? 'выбран' : 'из VK');
    } else throw Error('action');
  } finally {
    store.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error('Не удалось выполнить операцию. Проверьте привязку, проект, права и аргументы.');
    process.exitCode = 1;
  });
