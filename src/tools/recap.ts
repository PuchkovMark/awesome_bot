import type { AuthorizationContext } from '../contracts/index';
import type { RecapChoice } from '../core/chat-summaries/recap-period';
import { toolAuthorization } from './authorization';
import { historyInstant } from './history';
import type { RuntimeTool } from './registry';

export function recapTools(choice: RecapChoice, principal: AuthorizationContext): RuntimeTool[] {
  const { timestamp, timezone, known } = choice;
  const date = (at: number) => new Date(at).toISOString();
  const partial = {
    ...(known.from !== undefined && { from: date(known.from) }),
    ...(known.to !== undefined && { to: date(known.to) }),
    ...(known.calendar && { calendar: known.calendar }),
  };
  const clock = ' Время обращения ' + date(timestamp) + ', часовой пояс ' + timezone + '.';
  const bounds = Object.keys(partial).length
    ? ' Известная часть периода ' + JSON.stringify(partial) + '.'
    : '';
  const denied = { text: '{"error":"tool_denied"}', outcome: 'denied' as const };
  const invalid = { text: '{"error":"invalid_period"}', outcome: 'failed' as const };
  return [
    {
      name: 'chat_recap',
      description:
        'Пересказать, о чём говорили за период. Для последних N часов передай minutes=N×60, для всей истории all=true, иначе from/to ISO. Конец исключён. Для календарного периода из просьбы передай {}. Вызывай отдельно только по просьбе о пересказе чата.' +
        clock +
        bounds,
      access: 'read',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          minutes: { type: 'integer', minimum: 1 },
          all: { type: 'boolean', description: 'Вся доступная переписка.' },
          from: { type: 'string', maxLength: 40 },
          to: { type: 'string', maxLength: 40 },
        },
      },
      async execute(args, context) {
        const auth = toolAuthorization(context);
        if (!auth.allowed || auth.value !== principal) return denied;
        if (Object.keys(args).length === 0 && choice.requestedPeriod)
          return { text: '{}', recapAction: { kind: 'period', period: choice.requestedPeriod } };
        let from: number | undefined, to: number | undefined;
        if (args.all !== undefined) {
          if (
            args.all !== true ||
            args.minutes !== undefined ||
            args.from !== undefined ||
            args.to !== undefined
          )
            return invalid;
          from = Math.min(choice.firstAvailable?.() ?? timestamp - 1, timestamp - 1);
          to = timestamp;
        } else if (args.minutes !== undefined) {
          if (args.from !== undefined || args.to !== undefined) return invalid;
          to = timestamp;
          from = to - Number(args.minutes) * 60_000;
          if (!Number.isSafeInteger(from) || !Number.isFinite(new Date(from).getTime()))
            return invalid;
        } else {
          from = historyInstant(args.from);
          to = historyInstant(args.to);
        }
        if (from === undefined || to === undefined || from >= to) return invalid;
        return { text: '{}', recapAction: { kind: 'period', period: { from, to, timezone } } };
      },
    },
    {
      name: 'clarify_recap',
      description:
        'Спросить недостающий период действительной просьбы о пересказе. Вызывай отдельно.' +
        bounds,
      access: 'read',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['question'],
        properties: { question: { type: 'string', minLength: 1, maxLength: 512 } },
      },
      async execute(args, context) {
        const auth = toolAuthorization(context);
        if (!auth.allowed || auth.value !== principal) return denied;
        const question = String(args.question).trim();
        if (!question) return invalid;
        return { text: '{}', recapAction: { kind: 'clarify', question } };
      },
    },
  ];
}
