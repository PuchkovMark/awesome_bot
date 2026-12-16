// Только для одноразовой установки без сети. Условие успеха — фактический результат инструмента.
import { appendFileSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const log = (s) => appendFileSync('/tmp/intent-check', s + '\n');
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://opencode.ai/inference/go/openai/v1/chat/completions') {
    log('unexpected');
    throw new Error('Сеть стенда закрыта');
  }
  const { messages, tools } = JSON.parse(String(init.body));
  const previous = messages.at(-1);
  let content = 'Стенд не получил источник';
  let toolCalls;
  const evidence =
    previous?.role === 'tool'
      ? previous.content
      : previous?.role === 'user'
        ? JSON.parse(previous.content).evidence
        : undefined;
  if (existsSync('/tmp/intent-meme')) {
    const name = tools?.some(t=>t.function?.name==='make_meme') ? 'make_meme' : 'find_tools';
    log(name);
    content=null;
    const args = name==='find_tools' ? {query:'make_meme'} :
        {source:'current',scene:'postpone',top:'Переносим на пятницу',bottom:'Год уточним'};
    toolCalls=[{type:'function',id:'meme191_'+name,function:{name,arguments:JSON.stringify(args)}}];
  } else if (existsSync('/tmp/intent-pause')) {
    const name = tools?.some((t) => t.function?.name === 'pause_initiative')
      ? 'pause_initiative'
      : 'find_tools';
    if (!tools?.some((t) => t.function?.name === name)) {
      log('unexpected');
      throw new Error('В адресованном запросе нет каталога или выбранной операции');
    }
    log(name);
    content = null;
    toolCalls = [
      {
        type: 'function',
        id: 'pause195_' + name,
        function: {
          name,
          arguments: JSON.stringify(name === 'find_tools' ? { query: 'pause_initiative' } : {}),
        },
      },
    ];
  } else if (evidence) {
    if (JSON.stringify(evidence).includes('Журавль-194')) {
      log('evidence');
      content = 'Подтверждено по журналу. Журавль-194.';
      if (existsSync('/tmp/intent-delay')) {
        log('waiting');
        for (let i = 0; i < 180 && existsSync('/tmp/intent-delay'); i++) await sleep(100);
      }
    } else log('no-result');
  } else if (tools?.some((t) => t.function?.name === 'run_code')) {
    log('history');
    content = null;
    toolCalls = [
      {
        type: 'function',
        id: 'read194',
        function: {
          name: 'run_code',
          arguments: JSON.stringify({
            finish: true,
            code: 'return await callTool("history_search",{query:"Журавль",limit:3});',
          }),
        },
      },
    ];
  } else log('other');
  return Response.json({
    usage: { prompt_tokens: 100, completion_tokens: 35 },
    choices: [
      {
        finish_reason: toolCalls ? 'tool_calls' : 'stop',
        message: { role: 'assistant', content, ...(toolCalls && { tool_calls: toolCalls }) },
      },
    ],
  });
};
