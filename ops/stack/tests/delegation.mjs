// Имитация только внутри одноразового проекта без сети и с синтетическим шлюзом.
import { appendFileSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const log = (name) => appendFileSync('/tmp/delegation-check', name + '\n');
let interrupted = false;
function fail() {
  log('unexpected');
  throw new Error('Неожиданный запрос на изолированном стенде.');
}
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://opencode.ai/inference/go/openai/v1/chat/completions') fail();
  const { model, messages, max_tokens: output, tools = [] } = JSON.parse(String(init.body));
  const names = tools.map((t) => t.function.name);
  const last = messages.at(-1);
  const evidence = last?.role === 'tool' ? JSON.parse(last.content) : null;
  const calls = [];
  function call(name, id, args) {
    if (!names.includes(name)) fail();
    log(name);
    calls.push({ type: 'function', id, function: { name, arguments: JSON.stringify(args) } });
  }
  let content = null;
  if (model === process.env.LLM_DELEGATION_MODEL) {
    const hy4 = model === 'hy4-flash';
    const permitted = ['read_document', 'read_source', 'select_sources'];
    if (hy4) permitted.push('context_status', 'compact_context');
    if (names.some((n) => !permitted.includes(n))) fail();
    if (hy4 && permitted.some((n) => !names.includes(n))) fail();
    if (output !== (hy4 ? 65536 : 8192)) fail();
    log(model);
    if (!evidence) {
      call('read_document', 'file198', { start: 0, limit: 1 });
    } else {
      if (evidence.ref !== 'read:file198' || !evidence.text?.includes('document-fixture')) fail();
      log('evidence');
      if (existsSync('/tmp/delegation-delay')) {
        interrupted = true;
        log('waiting');
        for (let i = 0; i < 210 && existsSync('/tmp/delegation-delay'); i++) await sleep(100);
      }
      content = JSON.stringify({
        answer: 'Документ прочитан через шлюз.',
        citations: [evidence.ref],
        gaps: [],
        evidence: [{ ref: evidence.ref, quote: 'document-fixture' }],
      });
    }
  } else if (model === 'deepseek-v4.1-flash') {
    if (!evidence) {
      call('delegate', 'check198', {
        goal: 'Проверь точное содержимое файла.',
        sources: ['document'],
        tools: ['read_document'],
      });
    } else if (interrupted && evidence.status === 'cancelled') {
      if (
        evidence.answer !== '' ||
        evidence.citations?.length !== 0 ||
        evidence.evidence?.length ||
        evidence.details ||
        names.includes('read_delegation') ||
        last.content.includes('document-fixture')
      )
        fail();
      interrupted = false;
      log('cancelled');
      content = 'Не удалось подтвердить доступ к документу.';
    } else {
      if (evidence.status !== 'complete' || evidence.evidence?.[0]?.quote !== 'document-fixture')
        fail();
      interrupted = false;
      log('verified');
      content = 'Проверка 198. ' + evidence.answer;
    }
  } else fail();
  return Response.json({
    usage: { prompt_tokens: 100, completion_tokens: 35 },
    choices: [
      {
        finish_reason: calls.length ? 'tool_calls' : 'stop',
        message: { role: 'assistant', content, ...(calls.length && { tool_calls: calls }) },
      },
    ],
  });
};
