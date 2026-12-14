import { dirname } from 'node:path';
// Only an existing, owner-selected Codex App Server. No shell or arbitrary RPC on the VK link.
import WebSocket from 'ws';
import { once, EventEmitter } from 'node:events';
import { lstatSync, statSync } from 'node:fs';

export async function connectApp(path) {
  const socket = statSync(path),
    parent = lstatSync(dirname(path));
  if (
    !socket.isSocket() ||
    socket.uid !== process.getuid() ||
    parent.uid !== socket.uid ||
    parent.mode & 0o077
  )
    throw Error('private_socket_required');
  const child = new WebSocket('ws+unix://' + path + ':/', {
    handshakeTimeout: 5000,
    maxPayload: 8 * 1024 * 1024,
  });
  await once(child, 'open');
  let seq = 0;
  const waiting = new Map();
  const events = new EventEmitter();
  const send = (message) => child.send(JSON.stringify(message));
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timeout = setTimeout(() => {
        waiting.delete(id);
        reject(Error('rpc_timeout_' + method));
      }, 15000);
      waiting.set(id, (m) => {
        clearTimeout(timeout);
        if (m.error) reject(Error('rpc_error_' + method + '_' + m.error.code));
        else resolve(m.result);
      });
      send({ method, id, params });
    });
  child.on('message', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      child.terminate();
      return;
    }
    if (msg.method) events.emit('message', msg);
    else {
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  child.on('error', () => child.terminate());
  child.on('close', () => {
    for (const finish of waiting.values()) finish({ error: { code: 'closed' } });
    waiting.clear();
    events.emit('disconnected');
  });
  try {
    await call('initialize', {
      clientInfo: { name: 'owner_vk', title: 'Owner VK', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
  } catch (e) {
    child.terminate();
    throw e;
  }
  return {
    call,
    events,
    answer: (id, result) => send({ id, result }),
    close: () => child.terminate(),
  };
}
