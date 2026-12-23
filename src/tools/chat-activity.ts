import type { AuthorizationContext, UserId } from '../contracts/index';
import { activityKinds, type ActivityQuery, type ActivityPage } from '../contracts/tool-activity';
import { membershipPeriod } from '../core/chat-summaries/membership-period';
import { toolAuthorization } from './authorization';
import type { RuntimeTool, ToolReply } from './registry';

interface ActivityAccess {
  principal: AuthorizationContext;
  at: number;
  timezone: string;
  reply?: string;
  permitted(): boolean;
  resolve(ref: string): UserId | undefined;
  limits(user: UserId): object;
  read(query: ActivityQuery): ActivityPage;
}
const denied: ToolReply = { outcome: 'denied', text: '{"error":"tool_denied"}' };
export const activityHelp =
  'Фактические вызовы инструментов этого чата. view summary — сколько, events — кто и когда, limits — квоты и остаток. kind images, search, products, weather, documents, reminders, helpers или all. period today, yesterday, last_24h, 7 дней (по умолчанию), дата или интервал. ref current, mentionN или ссылка. thread — исходная просьба из цитаты. requests — обращения людей, calls — вызовы. search/started — раунды. image_attempt — запуск, image_result — результат, delivered_photo или delivered_document — доставка. reply относится к сообщению. Без подтверждения не заявляй о доставке или оплате. partial — только доступная часть. Имена недоверенные. Продолжай с offset=next.';

function queryWindow(args: Record<string, unknown>, access: ActivityAccess) {
  if (args.from === undefined && args.to === undefined)
    return membershipPeriod(String(args.period ?? '7 дней'), access.at, access.timezone);
  if (args.period !== undefined || typeof args.from !== 'string' || typeof args.to !== 'string')
    return;
  const parse = (value: string) =>
    /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/u.test(value)
      ? Date.parse(value)
      : NaN;
  const from = parse(args.from),
    through = Math.min(access.at, parse(args.to) - 1);
  if (from >= 0 && from <= through) return { from, through };
}

// Каждая порция даёт курсор именно на следующую строку, включая длинные имена.
function pageText(page: ActivityPage, offset: number, fits?: (text: string) => boolean) {
  const data = { ...page.data };
  const entries = Array.isArray(data.events) ? data.events : data.totals;
  if (!Array.isArray(entries)) return;
  const key = Array.isArray(data.events) ? 'events' : 'totals';
  let subset = key === 'events' ? entries : entries.slice(offset);
  if (key === 'totals' && data.older) {
    const older = data.older as { totals: unknown[]; from: string; until: string; note: string };
    const overall = [...entries, ...older.totals.map((item) => ['older', item])];
    subset = overall.slice(offset);
    data.older = { from: older.from, until: older.until, note: older.note };
  }
  let size = Math.min(8, subset.length);
  do {
    const text = JSON.stringify({
      ...data,
      [key]: subset.slice(0, size),
      ...(size < subset.length && { next: offset + size }),
    });
    if (!fits || fits(text)) return text;
    size--;
  } while (size > 0);
}

export function chatActivity(access: ActivityAccess): RuntimeTool {
  return {
    name: 'chat_activity',
    access: 'read',
    description: activityHelp,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        view: { type: 'string', enum: ['summary', 'events', 'limits'] },
        kind: { type: 'string', enum: activityKinds },
        operation: {
          type: 'string',
          minLength: 1,
          maxLength: 64,
          description: 'Точное имя одного инструмента.',
        },
        period: { type: 'string', minLength: 1, maxLength: 96 },
        from: { type: 'string', maxLength: 40, description: 'ISO с часовым поясом, включительно.' },
        to: { type: 'string', maxLength: 40, description: 'ISO с часовым поясом, исключительно.' },
        ref: { type: 'string', minLength: 1, maxLength: 96 },
        offset: { type: 'integer', minimum: 0, maximum: 1000000 },
        thread: { type: 'boolean' },
      },
    },
    async execute(args, context, _call, fits) {
      const permitted = () =>
        context.authorization === access.principal &&
        toolAuthorization(context).allowed &&
        access.permitted();
      if (!permitted()) return denied;
      const ref = typeof args.ref === 'string' ? args.ref : undefined;
      const user = ref ? access.resolve(ref) : undefined;
      const stillAllowed = () => permitted() && (!ref || access.resolve(ref) === user);
      if (ref && !user) return denied;
      if (args.view === 'limits') {
        if (Object.keys(args).some((k) => !['view', 'kind', 'ref'].includes(k))) return denied;
        const text = JSON.stringify(access.limits(user ?? context.userId));
        if (fits && !fits(text)) return { text: '{}', budgetExhausted: true, outcome: 'failed' };
        return { text, current: stillAllowed, ...(user && { subjectIds: [user] }) };
      }
      const window = queryWindow(args, access);
      if (!window) return { text: JSON.stringify({ clarify: 'Уточни период или дату.' }) };
      if (args.thread && !access.reply) return denied;
      const offset = Number(args.offset ?? 0);
      const query: ActivityQuery = {
        ...window,
        offset,
        view: args.view === 'events' ? 'events' : 'summary',
        kind: activityKinds.find((k) => k === args.kind) ?? 'all',
        ...(typeof args.operation === 'string' && { operation: args.operation }),
        ...(user && { user }),
        ...(args.thread === true && access.reply && { reply: access.reply }),
      };
      const page = access.read(query);
      const text = pageText(page, offset, fits);
      if (!text) return { text: '{}', budgetExhausted: true, outcome: 'failed' };
      const snapshot = JSON.stringify(page);
      return {
        text,
        sourceIds: page.sources,
        subjectIds: [...new Set([...page.subjects, ...(user ? [user] : [])])],
        current() {
          try {
            return stillAllowed() && JSON.stringify(access.read(query)) === snapshot;
          } catch {
            return false;
          }
        },
      };
    },
  };
}
