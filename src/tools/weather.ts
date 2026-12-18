import type { AuthorizationContext } from '../contracts/authorization';
import type { WebAnswer } from '../contracts/presentation-image';
import type { RuntimeTool } from './registry';
import { resolveCity } from '../weather/location';
import { weatherPeriod } from '../weather/period';
import { forecastSlice } from '../weather/forecast';
import type { WeatherSession } from '../weather/session';

export type WeatherOutcome = Awaited<ReturnType<WeatherSession>>['kind'];

export function weatherTool(
  principal: AuthorizationContext,
  read: WeatherSession,
  authorized: () => boolean,
  observe: (outcome: WeatherOutcome, durationMs: number) => void,
) {
  let used = false;
  const denied = { text: '{"status":"denied"}', outcome: 'denied' } as const;
  const tool: RuntimeTool = {
    name: 'get_weather',
    access: 'read',
    description:
      'Погода в городах России напрямую. Город бери из вопроса или контекста, при неоднозначности уточни. Сообщи местное время, город и только подтверждённые значения. Источник добавится автоматически. При сбое не повторяй и не ищи прогноз в вебе.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['city', 'view'],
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
        view: { type: 'string', enum: ['current', 'hourly', 'daily'] },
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
      const period = weatherPeriod(args);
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
      if (slice.status === 'unavailable') return { text: JSON.stringify(slice) };
      used = true;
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
      const credit =
        'Данные погоды по времени города — https://open-meteo.com/ (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/).';
      return { ...answer, text: answer.text.trimEnd() + '\n' + credit };
    },
  };
}
