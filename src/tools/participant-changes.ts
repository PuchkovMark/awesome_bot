import {
  changeDirections,
  type MovementData,
  type MovementQuery,
  type ParticipantChangesRequest,
  type NamedMovement,
} from '../contracts/participant-changes';
import type { AuthorizationContext, UserId } from '../contracts/index';
import { membershipPeriod } from '../core/chat-summaries/membership-period';
import { toolAuthorization } from './authorization';
import type { RuntimeTool, ToolReply } from './registry';

interface Access {
  principal: AuthorizationContext;
  group: boolean;
  at: number;
  timezone: string;
  permitted: () => boolean;
  read: (query: MovementQuery) => MovementData;
}
function request(args: Record<string, unknown>): ParticipantChangesRequest | undefined {
  if (args.subject === 'size' && Object.keys(args).length === 1) return { subject: 'size' };
  if (
    args.subject !== 'changes' ||
    typeof args.period !== 'string' ||
    args.period.length > 96 ||
    Object.keys(args).some((k) => !['subject', 'names', 'period'].includes(k))
  )
    return;
  const names = changeDirections.find((n) => n === args.names);
  if (args.names !== undefined && !names) return;
  return { subject: 'changes', period: args.period, ...(names && { names }) };
}
const denied: ToolReply = { outcome: 'denied', text: '{"error":"tool_denied"}' };
const limitName = (value: string | null) => {
  if (!value || /\b[a-z][\w-]*:[-\w]+|\[(id|club)\d+\|/iu.test(value)) return;
  return Array.from(value.replace(/\s+/gu, ' ').trim()).slice(0, 64).join('');
};
export function participantChanges(access: Access): RuntimeTool {
  return {
    name: 'participant_changes',
    access: 'read',
    description:
      'Численность по полной сверке (size) или вступления, уходы, исключения, прирост (changes). period: last_24h, today, yesterday или дата. Имена только на «кто»: names=joined, departed, left или removed. Учитывай неполный период и неопределённость.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        subject: { type: 'string', enum: ['changes', 'size'] },
        period: { type: 'string', minLength: 1, maxLength: 96 },
        names: { type: 'string', enum: [...changeDirections] },
      },
      required: ['subject'],
    },
    async execute(args, context, _call, fits) {
      const input = request(args);
      const permitted = () =>
        access.group &&
        context.authorization === access.principal &&
        toolAuthorization(context).allowed &&
        access.permitted();
      if (!input || !permitted()) return denied;
      const { at, timezone } = access;
      const window =
        input.subject === 'size'
          ? { from: at, through: at }
          : membershipPeriod(input.period, at, timezone);
      if (!window) return { text: JSON.stringify({ clarify: 'Уточни период или дату.' }) };
      const direction = input.subject === 'changes' ? input.names : undefined;
      const query = { ...window, at, ...(direction && { names: direction }) };
      const data = access.read(query);
      const seen = JSON.stringify(data);
      const current = () => {
        try {
          return permitted() && JSON.stringify(access.read(query)) === seen;
        } catch {
          return false;
        }
      };
      const time = (t: number) => new Date(t).toISOString();
      if (input.subject === 'size') {
        const s = data.snapshot;
        return {
          text: JSON.stringify({
            people: s?.people ?? null,
            checkedAt: s ? time(s.at) : null,
            ageMinutes: s ? Math.floor((at - s.at) / 60000) : null,
            stale: !s || !s.current || at - s.at > 3600000,
          }),
          current,
        };
      }
      const subjects: UserId[] = [];
      const people: (NamedMovement & { name: string })[] = [];
      if (direction && data.people.length) {
        const { adapter, chatId, userId, platform } = context;
        const capabilities = await adapter.capabilities({ chatId, userId }).catch(() => undefined);
        if (!current()) return denied;
        if (
          capabilities?.context.chatId === chatId &&
          (!capabilities.context.userId || capabilities.context.userId === userId) &&
          capabilities.support.getUserName === 'supported'
        ) {
          for (const { user, ...counts } of data.people) {
            if (!user.startsWith(platform + ':')) continue;
            const name = limitName(await adapter.getUserName(user).catch(() => null));
            if (!current()) return denied;
            if (name) {
              people.push({ ...counts, name });
              subjects.push(user);
            }
          }
        }
      }
      const total = data.total;
      const uncertain = !!(data.uncertain.joined || data.uncertain.departed);
      const result = {
        from: time(window.from),
        through: time(window.through),
        timezone,
        coverage: data.coverage,
        ...(data.coverage !== 'complete' && {
          observed: data.observed.map((p) => [time(p.from), time(p.through)]),
          moreIntervals: data.moreIntervals,
        }),
        total: total && { ...total, unknown: total.departed - total.voluntary - total.removed },
        ...(uncertain && { uncertain: data.uncertain }),
        ...(data.coverage === 'none'
          ? { note: 'Наблюдения нет. Итог неизвестен.' }
          : data.coverage === 'partial' || uncertain
            ? {
                note: 'Только подтверждённые события. Полный итог неизвестен. Укажи пробел или неопределённость.',
              }
            : {}),
      };
      const render = () =>
        JSON.stringify({
          ...result,
          ...(direction && {
            direction,
            untrustedNames: people,
            namesIncomplete: people.length < data.namedCount,
          }),
        });
      while (people.length && fits && !fits(render())) {
        people.pop();
        subjects.pop();
      }
      const text = render();
      if (fits && !fits(text)) return { text: '{}', budgetExhausted: true, outcome: 'failed' };
      return { text, current, subjectIds: subjects };
    },
  };
}
