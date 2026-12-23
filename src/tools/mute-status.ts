import type { AuthorizationContext, UserId } from '../contracts/index';
import { toolAuthorization } from './authorization';
import type { RuntimeTool, ToolReply } from './registry';

interface Access {
  principal: AuthorizationContext;
  group: boolean;
  permitted(): boolean;
  resolve(ref: string): UserId | undefined;
  names(): ReadonlyMap<UserId, { name: string; sourceId: number }>;
  read(
    user: UserId | undefined,
    offset: number,
  ): readonly {
    user: UserId;
    revision: string;
    count: number;
    startedAt: number;
  }[];
}
const denied: ToolReply = { outcome: 'denied', text: '{"error":"tool_denied"}' };
export const muteHelp =
  'Текущие муты этой беседы. Без ref — список, ref: current, reply, mentionN, warning или ссылка участника. messages — сколько разных сообщений замечено с начала этого мута, независимо от удаления. Снять мут можно только в кабинете в разделе «Участники и права».';

export function muteStatus(access: Access): RuntimeTool {
  return {
    name: 'participant_mutes',
    access: 'read',
    description: muteHelp,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ref: { type: 'string', minLength: 1, maxLength: 96 },
        offset: {
          type: 'integer',
          minimum: 0,
          maximum: 1000000,
          description: 'Продолжение с next.',
        },
      },
    },
    async execute(args, context, _call, fits) {
      const permitted = () =>
        access.group &&
        context.authorization === access.principal &&
        toolAuthorization(context).allowed &&
        access.permitted();
      if (!permitted()) return denied;
      const ref = typeof args.ref === 'string' ? args.ref : undefined;
      const offset = Number(args.offset ?? 0);
      const user = ref ? access.resolve(ref) : undefined;
      if (ref && (!user || offset)) return denied;
      const rows = access.read(user, offset);
      const snapshot = JSON.stringify(rows);
      const names = rows.length ? access.names() : undefined;
      const people = rows.slice(0, 8).map((row) => {
        const member = names?.get(row.user);
        const local = row.user.slice(context.platform.length + 1);
        return {
          ...(member &&
            !/\b[a-z][\w-]*:[-\w]+|\[(id|club)\d+\|/iu.test(member.name) && {
              name: Array.from(member.name.replace(/\s+/gu, ' ').trim()).slice(0, 48).join(''),
            }),
          ...(/^\d{1,20}$/u.test(local) && { number: local }),
          since: new Date(row.startedAt).toISOString(),
          messages: row.count,
        };
      });
      const render = () =>
        JSON.stringify({
          scope: 'current_mutes',
          people,
          counted: 'Увиденные Пеньком сообщения за каждый текущий мут. Число удалений неизвестно.',
          ...(rows.length > people.length && { next: offset + people.length }),
        });
      while (people.length > 1 && fits && !fits(render())) people.pop();
      const text = render();
      if (fits && !fits(text)) return { text: '{}', budgetExhausted: true, outcome: 'failed' };
      const subjectIds = rows.slice(0, people.length).map((row) => row.user);
      const sourceIds = subjectIds.flatMap((user) => {
        const name = names?.get(user);
        return name ? [name.sourceId] : [];
      });
      return {
        text,
        sourceIds,
        subjectIds,
        current() {
          try {
            return (
              permitted() &&
              (!ref || access.resolve(ref) === user) &&
              JSON.stringify(access.read(user, offset)) === snapshot
            );
          } catch {
            return false;
          }
        },
      };
    },
  };
}
