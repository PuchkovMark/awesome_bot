import { Buffer } from 'node:buffer';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { tools } from './tools.mjs';

const socketPath = process.argv[2] ?? '/run/awesome-bot-service/service.sock';
const unavailable = { ok: false, error: 'unavailable' };
const noStatus = {
  state: 'unavailable',
  serviceSocket: 'unavailable',
  instance: null,
  version: null,
  vk: 'unknown',
  queue: null,
};
const server = new Server(
  { name: 'vkbot', version: '1.0.0' },
  {
    capabilities: { tools: {} },
    instructions:
      'Ответ на вопрос о состоянии бери из status. Ленту owner_notices открывай только по прямой просьбе владельца показать уведомления. Для перезапуска требуется отдельная явная просьба владельца.',
  },
);

function call(body, signal) {
  return new Promise((resolve) => {
    let connected = false;
    const timeout = globalThis.AbortSignal.timeout(body.operation === 'restart' ? 42_000 : 5500);
    const req = request(
      {
        socketPath,
        path: '/v1/call',
        method: 'POST',
        agent: false,
        signal: globalThis.AbortSignal.any([signal, timeout]),
      },
      (res) => {
        let size = 0;
        const chunks = [];
        res.on('data', (part) => {
          size += part.length;
          if (size > 128 * 1024) {
            res.destroy();
            return;
          }
          chunks.push(part);
        });
        res.on('error', () => resolve({ reply: unavailable, uncertain: connected }));
        res.on('end', () => {
          try {
            const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (typeof reply.ok !== 'boolean') throw Error();
            resolve({ reply, uncertain: false });
          } catch {
            resolve({ reply: unavailable, uncertain: connected });
          }
        });
      },
    );
    req.on('socket', (socket) =>
      socket.once('connect', () => {
        connected = true;
      }),
    );
    req.on('error', () => resolve({ reply: unavailable, uncertain: connected }));
    req.end(JSON.stringify(body));
  });
}

async function execute(body, signal) {
  const { reply, uncertain } = await call(body, signal);
  if (body.operation === 'status') return reply.ok ? reply : { ok: true, value: noStatus };
  if (!['restart', 'force_restart'].includes(body.operation) || (!reply.ok && !uncertain))
    return reply;
  const deadline = globalThis.AbortSignal.timeout(45_000);
  const waiting = globalThis.AbortSignal.any([signal, deadline]);
  while (!waiting.aborted) {
    const status = (await call({ operation: 'status' }, waiting)).reply;
    if (
      status.ok &&
      status.value.instance &&
      status.value.instance !== body.instance &&
      status.value.state === 'running' &&
      status.value.vk === 'connected'
    )
      return {
        ok: true,
        value: {
          state: 'ready',
          previousInstance: body.instance,
          instance: status.value.instance,
          version: status.value.version,
        },
      };
    await delay(300, undefined, { signal: waiting }).catch(() => {});
  }
  return { ok: false, error: 'restart_unconfirmed', previousInstance: body.instance };
}

function validInput(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  if (!schema.required.every((key) => Object.hasOwn(args, key))) return false;
  return Object.entries(args).every(([key, value]) => {
    if (!Object.hasOwn(schema.properties, key)) return false;
    const def = schema.properties[key];
    if (def.type === 'boolean') return typeof value === 'boolean';
    if (def.enum) return def.enum.includes(value);
    if (def.maxLength)
      return (
        typeof value === 'string' &&
        !!value.trim() &&
        !value.includes('\0') &&
        Buffer.byteLength(value) <= def.maxLength
      );
    if (def.type === 'integer')
      return Number.isSafeInteger(value) && value >= def.minimum && value <= def.maximum;
    return (
      typeof value === 'string' && value.length <= 64 && new RegExp(def.pattern, 'u').test(value)
    );
  });
}
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
  const spec = tools.find((t) => t.name === params.name);
  const args = params.arguments ?? {};
  const reply =
    spec && validInput(spec.inputSchema, args)
      ? await execute({ operation: spec.name, ...args }, signal)
      : { ok: false, error: 'invalid_request' };
  const result = reply.ok ? reply.value : reply;
  return {
    isError: !reply.ok,
    content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent: result,
  };
});
await server.connect(new StdioServerTransport());
