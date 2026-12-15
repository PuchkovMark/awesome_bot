// Загружается только в одноразовом Пеньке без сети. Ни один запрос не выходит из процесса.
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

assert.match(readFileSync('/run/secrets/settings', 'utf8'), /SERPER_API_KEY=FAKE_SERPER_185/u);
const record = (name) => appendFileSync('/var/lib/penek/data/news-193.log', name + '\n');
const url = 'https://press.example/platform';
const title = 'В Воронеже открыли платформу';
const fact = 'В Воронеже открыли платформу Ромашка-193.';
const query = 'Воронеж городские новости';

dns.lookup = async (host) => {
  assert.equal(host, 'press.example');
  return [{ address: '93.184.216.34', family: 4 }];
};
https.request = (target, options, receive) => {
  assert.equal(target.href, url);
  const request = new EventEmitter();
  request.end = () => {
    record('page');
    const response = Readable.from([Buffer.from('<article><p>' + fact + '</p></article>')]);
    response.statusCode = 200;
    response.headers = { 'content-type': 'text/html' };
    receive(response);
  };
  return request;
};
syncBuiltinESMExports();

globalThis.fetch = async (address, init) => {
  const payload = JSON.parse(String(init.body));
  if (String(address) === 'https://google.serper.dev/news') {
    assert.equal(payload.q, query);
    record('news');
    return Response.json({ news: [{ link: url, title, date: new Date().toISOString() }] });
  }
  if (String(address) !== 'https://opencode.ai/inference/go/openai/v1/chat/completions') {
    record('unexpected');
    throw Error('Непредусмотренный вызов');
  }
  record('model');
  const last = payload.messages.at(-1);
  const data = last.role === 'user' ? JSON.parse(last.content) : undefined;
  let message;
  if (data?.evidence || last.tool_call_id === 'search193') {
    const evidence = data?.evidence?.[0] ?? JSON.parse(last.content);
    const item = evidence.results.find(
      (r) => r.title === title && r.excerpt.includes('Ромашка-193'),
    );
    assert.ok(item?.ref);
    assert.equal(evidence.coverage, 'partial');
    record('evidence');
    message = {
      role: 'assistant',
      content: 'По доступной публикации. ' + fact + ' [[source:' + item.ref + ']]',
    };
  } else {
    const search = last.role === 'tool';
    const name = search ? 'run_code' : 'find_tools';
    const args = search
      ? {
          finish: true,
          code:
            'return await callTool("web_search",' +
            JSON.stringify({ kind: 'news', query, period: 'today' }) +
            ');',
        }
      : { query: 'web_search' };
    assert.ok(payload.tools.some((t) => t.function.name === name));
    message = {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          type: 'function',
          id: search ? 'search193' : 'tools193',
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    };
  }
  return Response.json({
    usage: { prompt_tokens: 100, completion_tokens: 25 },
    choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }],
  });
};
