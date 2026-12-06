import type { BotRole, ConnectionScope } from '../contracts/index';
import type { RuntimeTool } from '../tools/registry';
import { commandHelp } from './command-help';

export function commandHelpTool(options: {
  readonly group?: ConnectionScope;
  readonly actor: string;
  readonly topic?: string;
  read(): Promise<
    | {
        role: BotRole;
        enabled: boolean;
        mode: 'normal' | 'active' | 'silent';
        current(): boolean;
      }
    | undefined
  >;
}): RuntimeTool {
  return {
    name: 'command_help',
    description:
      'Узнать команды автора, синтаксис, примеры и где их использовать. Темы: профиль, анкета, напоминания, управление, расход.',
    access: 'read',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { topic: { type: 'string', maxLength: 64 } },
    },
    async execute(args, _context, _call, fits) {
      const state = await options.read();
      if (!state?.current()) return { text: '{"error":"tool_denied"}', outcome: 'denied' };
      const requested = String(args.topic ?? '')
        .trim()
        .toLocaleLowerCase('ru');
      const candidate = /расход|токен|бюджет/u.test(requested)
        ? 'расход'
        : ['профиль', 'анкета', 'напоминания', 'управление'].includes(requested)
          ? requested
          : '';
      const topic = options.topic ?? candidate;
      const lines = commandHelp(
        state.role,
        options.group,
        state.enabled,
        state.mode,
        options.actor,
        topic ? '/помощь ' + topic : '/помощь',
        true,
      )
        .split('\n')
        .filter(Boolean);
      const entries: { syntax?: string; usage: string }[] = [];
      const serialize = (incomplete: boolean) =>
        JSON.stringify({ chat: options.group ? 'group' : 'private', entries, incomplete });
      for (const line of lines) {
        const separator = line.indexOf(' — ');
        entries.push(
          separator > 0
            ? { syntax: line.slice(0, separator), usage: line.slice(separator + 3) }
            : { usage: line },
        );
        if (fits && !fits(serialize(true))) {
          entries.pop();
          break;
        }
      }
      const text = serialize(entries.length < lines.length);
      return !fits || fits(text)
        ? { text, current: state.current }
        : { text: '{}', outcome: 'failed', budgetExhausted: true };
    },
  };
}
