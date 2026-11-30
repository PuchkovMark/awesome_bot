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
        'Пересказать переписку за выбранный период и сразу отправить итог. Выбирай для реальной просьбы о пересказе. Если участник обсуждает идею команды, ответь ему обычным текстом. Для последних N часов передай N × 60 в minutes, иначе обе границы ISO с Z или смещением. Конец интервала исключён. Вызывай отдельно.' +
        clock +
        bounds,
      access: 'read',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          minutes: { type: 'integer', minimum: 1 },
          from: { type: 'string', maxLength: 40 },
          to: { type: 'string', maxLength: 40 },
        },
      },
      async execute(args, context) {
        const auth = toolAuthorization(context);
        if (!auth.allowed || auth.value !== principal) return denied;
        let from: number | undefined, to: number | undefined;
        if (args.minutes !== undefined) {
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
        'Уточнить срок для пересказа, который автор уже попросил выполнить. Предложение добавить команду обсуди обычным ответом. Если нужен пересказ и его период нельзя понять из диалога, задай короткий вопрос своими словами. Вызывай отдельно.' +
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
