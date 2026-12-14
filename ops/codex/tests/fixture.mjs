import { once } from 'node:events';
import { mkdtempSync, writeFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { connectApp } from '../protocol.mjs';

export async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-vk-'));
  const env = {
    HOME: dir,
    CODEX_HOME: join(dir, 'home'),
    PATH: process.env.PATH,
    NO_PROXY: '127.0.0.1,localhost',
    LANG: 'C.UTF-8',
  };
  mkdirSync(env.CODEX_HOME);
  const workspace = join(dir, 'project');
  mkdirSync(workspace);
  const socket = join(dir, 'server.sock');
  const requests = [];
  const provider = createServer(async (req, res) => {
    const pieces = [];
    for await (const chunk of req) pieces.push(chunk);
    if (!req.url.endsWith('/responses')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const raw = Buffer.concat(pieces).toString();
    const data = JSON.parse(raw);
    requests.push(data);
    const id = String(requests.length);
    const ask =
      data.input.some(
        (item) => item.role === 'user' && JSON.stringify(item).includes('Задай вопрос'),
      ) && !data.input.some((item) => item.type === 'function_call_output');
    const item = ask
      ? {
          type: 'function_call',
          name: 'request_user_input',
          call_id: 'ask-' + id,
          arguments: JSON.stringify({
            questions: [
              {
                id: 'continue',
                header: 'Тест',
                question: 'Продолжить?',
                options: [
                  { label: 'Продолжай', description: 'Дальше' },
                  { label: 'Стой', description: 'Пауза' },
                ],
              },
            ],
          }),
        }
      : {
          id: 'msg-' + id,
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          content: [{ type: 'output_text', text: 'Принято ' + id }],
        };
    res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
    const event = (type, fields) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
    event('response.created', {
      response: { id: 'resp-' + id, status: 'in_progress', output: [] },
    });
    event('response.output_item.added', { output_index: 0, item });
    event('response.output_item.done', { output_index: 0, item });
    event('response.completed', {
      response: {
        id: 'resp-' + id,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    });
    res.end();
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  writeFileSync(
    join(env.CODEX_HOME, 'config.toml'),
    `model_provider = "fixture"
model = "gpt-5.4"
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:${provider.address().port}/v1"
wire_api = "responses"
[features]
default_mode_request_user_input = true
`,
  );
  const server = spawn('codex', ['app-server', '--listen', 'unix://' + socket], {
    cwd: workspace,
    stdio: ['ignore', 'ignore', 'pipe'],
    env,
  });
  let errors = '';
  server.stderr.on('data', (c) => {
    errors = (errors + c).slice(-1000);
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    if (server.exitCode === null && !server.signalCode) {
      server.kill('SIGKILL');
      await once(server, 'close');
    }
    provider.closeAllConnections();
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100 && !existsSync(socket); i++) await delay(50);
  if (!existsSync(socket)) throw Error('fixture failed ' + errors);
  async function client() {
    const c = await connectApp(socket);
    clients.push(c);
    const log = [];
    c.events.on('message', (m) => log.push(m));
    const wait = async (method, threadId) => {
      for (let i = 0; i < 160; i++) {
        const msg = log.find((m) => m.method === method && m.params.threadId === threadId);
        if (msg) return msg;
        await delay(50);
      }
      throw Error(
        'no ' +
          method +
          ' ' +
          [...new Set(log.map((m) => m.method))].join(',') +
          ' ' +
          String(log.find((m) => m.method === 'error')?.params?.error?.message).slice(0, 100),
      );
    };
    return { ...c, log, wait };
  }
  return { client, workspace, requests, dir, socket };
}
