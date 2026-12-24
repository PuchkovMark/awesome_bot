import type { BotRole } from '../contracts/index';
import type { CommandAction } from '../contracts/command-action';

const operations: readonly CommandAction[] = [
  {
    action: 'help',
    description: 'Список моих команд или объяснение, как ими пользоваться. Тема по желанию.',
    argument: 'topic',
  },
];
export function commandCatalog(role: BotRole, group: boolean) {
  return operations.filter(
    (item) =>
      (!item.chat || item.chat === (group ? 'group' : 'private')) &&
      (!item.minimumRole || role === 'owner' || role === item.minimumRole),
  );
}
