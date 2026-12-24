import type { ToolContext } from '../../contracts/tool';
import type { RuntimeTool } from '../../tools/registry';
import { mastraTools } from './tools';

const branchReads = new Set([
  'history_search',
  'history_period',
  'history_read',
  'read_document',
  'web_search',
  'open_web_page',
  'calculate',
]);

// Реестр и выданные ссылки принадлежат конкретному помощнику. Перед чтением
// и после ожидания проверяем, что именно это право по-прежнему доступно.
export function branchReaders(
  tools: readonly RuntimeTool[],
  context: ToolContext,
  current: () => boolean,
  allowed: (name: string) => boolean,
) {
  const local = tools.filter((t) => t.access === 'read' && branchReads.has(t.name));
  const registry = mastraTools(local, context, current);
  const allowedTools = () => (current() ? local.filter((t) => allowed(t.name)) : []);
  return {
    allowedTools,
    async execute(
      call: Parameters<typeof registry.execute>[0],
      fits: Parameters<typeof registry.execute>[3],
      activity: Parameters<typeof registry.execute>[5],
    ) {
      const result = await registry.execute(call, allowedTools(), true, fits, undefined, activity);
      if (!current() || !allowed(call.name))
        return { outcome: 'denied', text: '{"error":"tool_denied"}' } as const;
      return result;
    },
  };
}
