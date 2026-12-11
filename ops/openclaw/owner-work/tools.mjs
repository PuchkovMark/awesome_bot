const str = { type: 'string' },
  integer = { type: 'integer', minimum: 1 };
function tool(name, description, properties, required = Object.keys(properties)) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  };
}
const table = { ...str, description: 'Имя рабочей таблицы.' },
  requestId = {
    ...str,
    description: 'Уникальный ключ просьбы. Для повтора используй тот же ключ.',
  },
  server = { ...str, description: 'ID из mcp_catalog.' };
export const tools = [
  tool('work_tables', 'Перечислить рабочие таблицы владельца.', {}),
  tool('work_schema', 'Прочитать столбцы таблицы.', { table }),
  tool(
    'work_rows',
    'Показать последние записи по убыванию id. По умолчанию десять.',
    { table, limit: { ...integer, maximum: 100 }, beforeId: integer },
    ['table'],
  ),
  tool(
    'work_propose',
    'Предложить изменение для подтверждения в SSH. create_table/add_columns используют columns с типами text, integer, number, boolean, date, timestamp. insert/update используют values. Столбец id создаётся автоматически. update/delete требуют id.',
    {
      requestId,
      change: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['create_table', 'add_columns', 'insert', 'update', 'delete', 'drop_table'],
          },
          table,
          columns: { type: 'object', additionalProperties: str },
          values: { type: 'object', additionalProperties: true },
          id: integer,
        },
        required: ['table', 'action'],
        additionalProperties: false,
      },
    },
  ),
  tool('work_request_status', 'Прочитать результат просьбы после решения в SSH.', { requestId }),
  tool(
    'mcp_catalog',
    'Показать проверенные MCP с источниками, версиями, правами и состоянием подключения.',
    {},
  ),
  tool('mcp_connect', 'Предложить владельцу подключить конкретную проверенную версию MCP.', {
    requestId,
    server,
  }),
  tool('mcp_tools', 'Прочитать реальные доступные инструменты одобренного MCP.', { server }),
  tool('mcp_call', 'Вызвать разрешённый инструмент одобренного MCP с его аргументами.', {
    server,
    tool: str,
    arguments: { type: 'object', additionalProperties: true },
  }),
];
