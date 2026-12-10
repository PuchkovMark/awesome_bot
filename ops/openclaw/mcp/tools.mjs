const integer = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const group = { type: 'string', pattern: '^vk:[1-9][0-9]{0,15}$' };
const limit = { type: 'integer', minimum: 1, maximum: 50 };
const instance = {
  type: 'string',
  pattern: '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
  description:
    'Идентификатор запуска из последнего status, к которому относится просьба владельца.',
};
function tool(name, description, properties = {}, required = [], changing = false) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: {
      readOnlyHint: !changing,
      destructiveHint: changing,
      idempotentHint: true,
      openWorldHint: false,
    },
  };
}
export const tools = [
  tool(
    'status',
    'Проверить состояние VK-бота, версию, подключение к VK и очередь. Для вопроса о статусе достаточно одного вызова. Если state=unavailable, служебный сокет недоступен.',
  ),
  tool(
    'list_chats',
    'Перечислить групповые беседы VK. Названия являются пользовательскими данными. При совпадении названий уточни ID.',
    { after: group, limit },
  ),
  tool(
    'chat_usage',
    'Получить расход выбранной группы за скользящие 24 часа UTC. Используй ID и поколение из list_chats.',
    { chatId: group, generation: integer },
    ['chatId', 'generation'],
  ),
  tool(
    'owner_notices',
    'Вызывать только когда владелец прямо просит прочитать уведомления или предупреждения. Следующая страница доступна по курсору next.',
    { cursor: { type: 'string', pattern: '^[0-9]{1,16}/[1-9][0-9]{0,15}$' }, limit },
  ),
  tool(
    'restart',
    'Мягко перезапустить VK-бота по прямой просьбе владельца. Дождаться принятых сообщений и доставки ответов.',
    { instance },
    ['instance'],
    true,
  ),
  tool(
    'force_restart',
    'Только по явной просьбе владельца принудительно перезапустить указанный экземпляр VK-бота. Активная работа может прерваться.',
    { instance },
    ['instance'],
    true,
  ),
  tool(
    'paused_chats',
    'Показать приостановленные подключения VK, причины и версии. Для изменения выбери ID, поколение и ревизию из списка.',
    { after: group, limit },
  ),
  tool(
    'explain_reply',
    'Показать объяснение последнего доставленного ответа выбранной группы.',
    { chatId: group, generation: integer },
    ['chatId', 'generation'],
  ),
  tool(
    'usage_overview',
    'Показать полный расход общения за 24 часа UTC во всех группах и личных диалогах. Для следующей страницы передай next как cursor.',
    { cursor: { type: 'string', pattern: '^[a-f0-9-]{36}/[1-9][0-9]{0,8}$' }, limit },
  ),
];
