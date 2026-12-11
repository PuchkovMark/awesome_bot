import { Buffer } from 'node:buffer';
import { createServer, request } from 'node:http';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { once } from 'node:events';
const max = 2 * 1024 * 1024;
export function rpc(address, path, body, signal = globalThis.AbortSignal.timeout(12000)) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        ...address,
        path,
        method: 'POST',
        agent: false,
        signal,
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (data) => {
          size += data.length;
          if (size > max) res.destroy(Error('result_too_large'));
          else chunks.push(data);
        });
        res.on('end', () => {
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString());
            if (!result.ok) throw Error(result.error);
            resolve(result.value);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}
export async function serve(address, handler, mode = 0o600) {
  const publicErrors = new Set([
    'invalid_request',
    'unknown_server',
    'not_approved',
    'request_conflict',
    'missing_row',
    'missing_table',
    'table_exists',
    'invalid_ticket',
    'invalid_decision',
    'unknown_operation',
    'too_large',
    'catalog_changed',
  ]);
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 10000 }, async (req, res) => {
    let result;
    try {
      if (req.url !== '/v1/call' || req.method !== 'POST') throw Error('invalid_request');
      let size = 0;
      const parts = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 128 * 1024) throw Error('too_large');
        parts.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(parts).toString());
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        typeof body.operation !== 'string'
      )
        throw Error('invalid_request');
      const { operation, ...args } = body;
      result = { ok: true, value: await handler(operation, args) };
    } catch (e) {
      result = { ok: false, error: publicErrors.has(e.message) ? e.message : 'unavailable' };
    }
    let serialized = JSON.stringify(result);
    if (Buffer.byteLength(serialized) > max) serialized = '{"ok":false,"error":"too_large"}';
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(serialized);
  });
  server.maxConnections = 24;
  if (typeof address === 'string') {
    const old = await lstat(address).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (old) {
      if (!old.isSocket()) throw Error('occupied');
      await unlink(address);
    }
  }
  const started = once(server, 'listening');
  server.listen(address);
  await started;
  if (typeof address === 'string') await chmod(address, mode);
  return server;
}
