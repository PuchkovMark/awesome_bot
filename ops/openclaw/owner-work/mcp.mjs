import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { rpc } from './http.mjs';
import { tools } from './tools.mjs';
const server = new Server(
  { name: 'ownerwork', version: '1.0.0' },
  {
    capabilities: { tools: {} },
    instructions:
      'Рабочая база владельца. Изменения банка данных и подключение MCP требуют выбора в терминале владельца. Сообщай статус предложения. Для чтения используй work_rows и work_schema.',
  },
);
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
  try {
    if (
      !tools.some((t) => t.name === params.name) ||
      Object.hasOwn(params.arguments ?? {}, 'operation')
    )
      throw Error('invalid_request');
    const value = await rpc(
      { hostname: 'owner-work', port: 8110 },
      '/v1/call',
      { operation: params.name, ...params.arguments },
      globalThis.AbortSignal.any([signal, globalThis.AbortSignal.timeout(14000)]),
    );
    return { content: [{ type: 'text', text: JSON.stringify(value) }] };
  } catch (e) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: /^[a-z_]{1,40}$/u.test(e.message) ? e.message : 'unavailable',
          }),
        },
      ],
    };
  }
});
await server.connect(new StdioServerTransport());
