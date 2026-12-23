import type { AuthorizationContext } from '../contracts/authorization';
import type { WebAnswer } from '../contracts/presentation-image';
import type { RuntimeTool } from './registry';
import { resolveCity } from '../weather/location';
import { weatherPeriod } from '../weather/period';
import { forecastSlice } from '../weather/forecast';
import type { WeatherSession } from '../weather/session';

export type WeatherOutcome = Awaited<ReturnType<WeatherSession>>['kind'];

// Старая подпись могла попасть в историю как адрес, ссылка Markdown или текст в скобках.
// Очистка касается только двух адресов в отдельном прогнозе. Веб-источники остаются целыми.
const weatherUrl =
  /https?:\/\/(?:www\.)?(?:open-meteo\.com(?:\/[\w/-]*)?|creativecommons\.org\/licenses\/by\/4\.0\/?(?:deed\.[a-z-]+)?)(?=$|\s|[>)\]]|[.,!?](?:\s|$))/giu;
function withoutWeatherLinks(text: string) {
  return text
    .split('\n')
    .map((line) => {
      const cleaned = line.replace(weatherUrl, '');
      if (cleaned === line) return line;
      return cleaned
        .replace(/\[[^\]\n]{1,80}\]\(\)|\(\s*\)|<>/gu, '')
        .trim()
        .replace(/^[·|]+|[·|]+$/gu, '')
        .trim()
        .replace(/[ \t]{2,}/gu, ' ')
        .replace(/^[-.,:–—]$/u, '');
    })
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export function weatherTool(
  principal: AuthorizationContext,
  read: WeatherSession,
  authorized: () => boolean,
  observe: (outcome: WeatherOutcome, durationMs: number) => void,
) {
  let used = false;
  let includeLink = false;
  const denied = { text: '{"status":"denied"}', outcome: 'denied' } as const;
  const tool: RuntimeTool = {
    name: 'get_weather',
    access: 'read',
    description:
      'Погода в городах России. При продолжении про те же дни сохрани город из ответа или недавней просьбы. Тёзок уточни. Следующая календарная неделя — next_week без дат, ближайшие 7 дней — daily count=7. Начни с температуры, время местное. Только погода. Не копируй подписи и ссылки из истории. По просьбе об источнике view=source без города. Адрес вручную не пиши. При сбое без повтора и веб-поиска.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['view'],
      properties: {
        city: {
          type: 'string',
          minLength: 1,
          maxLength: 80,
          description: 'Название города в именительном падеже',
        },
        region: {
          type: 'string',
          minLength: 1,
          maxLength: 100,
          description: 'Для тёзок, как в списке уточнения',
        },
        view: { type: 'string', enum: ['current', 'hourly', 'daily', 'next_week', 'source'] },
        link: {
          type: 'boolean',
          description:
            'true только по явной просьбе дать ссылку на сервис. Она добавится автоматически.',
        },
        day: {
          type: 'integer',
          minimum: 0,
          maximum: 6,
          description: '0 сегодня, 1 завтра по времени города',
        },
        hour: {
          type: 'integer',
          minimum: 0,
          maximum: 23,
          description: 'Первый местный час для hourly',
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 24,
          description: 'Дней (до 7) или часов (до 24), по умолчанию 1',
        },
      },
    },
    async execute(args, context) {
      if (
        context.authorization !== principal ||
        principal.chatId !== context.chatId ||
        principal.userId !== context.userId ||
        !authorized()
      )
        return denied;
      const { link = false, ...forecast } = args;
      if (typeof link !== 'boolean') return denied;
      if (forecast.view === 'source') {
        if (Object.keys(forecast).length !== 1) return denied;
        used = true;
        includeLink ||= link;
        return {
          text: JSON.stringify({ status: 'ok', source: 'Open-Meteo' }),
          current: authorized,
        };
      }
      const period = weatherPeriod(forecast);
      if (!period)
        return {
          text: '{"status":"invalid_period","hint":"Доступны семь местных дат с сегодняшнего дня."}',
        };
      const resolved = resolveCity(args.city, args.region);
      if (resolved.status !== 'ok') return { text: JSON.stringify(resolved) };
      const start = performance.now();
      const result = await read(resolved.place);
      observe(result.kind, Math.floor(performance.now() - start));
      if (!authorized() || result.kind === 'denied') return denied;
      if (!('data' in result))
        return {
          text: JSON.stringify({
            status: result.kind,
            hint: 'Нет свежего прогноза. Сообщи об этом, не повторяй и не переходи к веб-поиску.',
          }),
        };
      const slice = forecastSlice(resolved.place, result.data, period);
      used = true;
      includeLink ||= link;
      if (!('rows' in slice)) return { text: JSON.stringify(slice), current: authorized };
      // Полные ключи на каждую из 24 строк не помещаются в бюджет результата.
      const columns = Object.keys(slice.rows[0]!);
      const text = JSON.stringify({
        ...slice,
        columns,
        rows: slice.rows.map((row) => Object.values(row)),
      });
      return { text, current: authorized };
    },
  };
  return {
    tool,
    finish(answer: WebAnswer): WebAnswer {
      if (!used || !answer.text) return answer;
      if (!authorized()) return { text: '', sources: [], photos: [] };
      // В смешанном ответе веб-поиск уже проверил адреса и добавил
      // сведения о правах на фотографии. Не меняем эти источники.
      const url = 'https://open-meteo.com/';
      const text =
        answer.sources.length || answer.photos.length
          ? answer.text
          : withoutWeatherLinks(answer.text);
      return {
        ...answer,
        text: includeLink && !text.includes(url) ? text.trimEnd() + '\n' + url : text,
      };
    },
  };
}
