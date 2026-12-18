// Только для одноразовой установки без сети. Условие успеха — фактический результат инструмента.
import { appendFileSync, existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
const log = (s) => appendFileSync('/tmp/intent-check', s + '\n');
// В стенде нет сети. Подменяем только чтение HTTP, сохраняя обработку ответа в Пеньке.
if (existsSync('/opt/weather.ts')) {
  const { weatherData } = await import(new URL('./weather.ts', import.meta.url).href);
  registerHooks({
    resolve(name, context, next) {
      if (context.parentURL?.endsWith('/weather/open-meteo.js') && name.endsWith('/web-search/public-resource.js')) {
        return { shortCircuit: true, url: 'data:text/javascript,export const publicResources=()=>globalThis.forecastFixture' };
      }
      return next(name, context);
    },
  });
  globalThis.forecastFixture = async (url) => {
    const { origin, pathname, searchParams: params } = new URL(url);
    const center = [params.get('latitude'), params.get('longitude')].join(',');
    if (origin + pathname !== 'https://api.open-meteo.com/v1/forecast' ||
      !['51.6593,39.1969', '54.1921,37.6154'].includes(center) ||
      [...params.keys()].sort().join(',') !== 'current,daily,forecast_days,hourly,latitude,longitude,timezone,wind_speed_unit') {
      log('unexpected');
      throw new Error('Внешний запрос стенда не соответствует прогнозу');
    }
    log('forecast');
    if (center.startsWith('54.')) return { kind: 'unavailable' };
    const local = new Date(Math.floor(Date.now() / 900000) * 900000 + 3 * 3600000);
    return { kind: 'ok', url, body: Buffer.from(JSON.stringify(weatherData(local.toISOString().slice(0, 16)))) };
  };
}
globalThis.fetch = async (url, init) => {
  // Проверка готовности локального процесса выполняется даже без поисковых запросов.
  if (String(url) === 'http://127.0.0.1:8888/healthz') return new Response('OK');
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
  if (!tools?.length && previous?.role === 'user' && typeof JSON.parse(previous.content).current === 'string') {
    content = JSON.stringify({mode:'direct'});
  } else if (existsSync('/tmp/intent-weather')) {
    const outage = existsSync('/tmp/intent-outage');
    if (evidence) {
      const value = JSON.stringify(evidence);
      if (outage && value.includes('unavailable')) content = 'Тула. Прогноз недоступен.';
      else if (!outage && value.includes('Воронеж') && value.includes('-13.8'))
        content = 'Воронеж. Ощущается как −13,8 °C.';
      else log('unexpected');
    } else if (tools?.some((t) => t.function?.name === 'get_weather')) {
      log('get_weather');
      content = null;
      const args = { city: outage ? 'Тула' : 'Воронеж', view: 'current' };
      toolCalls = [{ type: 'function', id: 'forecast206', function: { name: 'get_weather', arguments: JSON.stringify(args) } }];
    } else log('unexpected');
  } else if (existsSync('/tmp/intent-meme')) {
    const meme = tools?.find(t=>t.function?.name==='make_meme');
    const name = meme ? 'make_meme' : 'find_tools';
    const scenes = meme?.function.parameters.properties.scene.enum;
    const scene = scenes?.includes('postpone') ? 'postpone' : 'later';
    log(name);
    content=null;
    const args = name==='find_tools' ? {query:'make_meme'} :
        {source:'current',scene,top:'Переносим на пятницу',bottom:'Год уточним'};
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
