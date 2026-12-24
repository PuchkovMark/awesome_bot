import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { createToolRegistry, type ToolExecution } from '../../tools/registry';

// Права, проверку схемы конкретной операции и учёт исполнения сохраняет
// реестр. Mastra принимает только идентификатор и строку аргументов.
const invocation = z.strictObject({ id: z.string().min(1), arguments: z.string() });
// Ответ может включать функции повторной проверки источника. Их нельзя
// потерять при преобразовании результата в обычный JSON.
const reply = z.custom<ToolExecution>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    'text' in value &&
    typeof value.text === 'string' &&
    'outcome' in value &&
    (value.outcome === 'success' || value.outcome === 'failed' || value.outcome === 'denied'),
);
type Registry = ReturnType<typeof createToolRegistry>;

export function mastraTools(...parameters: Parameters<typeof createToolRegistry>): Registry {
  const registry = createToolRegistry(...parameters);
  return {
    schemas: registry.schemas,
    async execute(call, issued, ...controls) {
      const schema = issued.find((item) => item.name === call.name);
      if (!schema) return { text: '{"error":"tool_denied"}', outcome: 'denied' };
      const step = createTool({
        id: schema.name,
        description: schema.description,
        inputSchema: invocation,
        outputSchema: reply,
        execute: async ({ id, arguments: args }): Promise<ToolExecution> =>
          registry.execute({ name: schema.name, id, arguments: args }, issued, ...controls),
      });
      const outcome = await step.execute?.({ id: call.id, arguments: call.arguments });
      if (!outcome || !('outcome' in outcome))
        return { text: '{"error":"tool_denied"}', outcome: 'denied' };
      return outcome;
    },
  };
}
