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
const target = { chatId: group, generation: integer };
const key = {
  type: 'string',
  pattern: '^[A-Za-z0-9_-]{1,64}$',
  description:
    'Уникальный ключ этой просьбы. При потере ответа повтори вызов с тем же ключом и параметрами.',
};
const change = { ...target, requestId: key };
const selected = {
  ...change,
  revision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
};
const enabled = { type: 'boolean' };
const choices = (...values) => ({ type: 'string', enum: values });
const ownerTool = (name, description, fields) =>
  tool(name, description, fields, Object.keys(fields), Object.hasOwn(fields, 'requestId'));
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
  ownerTool(
    'continue_chat',
    'Продолжить выбранную приостановленную беседу с сохранением истории.',
    selected,
  ),
  ownerTool('chat_settings', 'Посмотреть настройки выбранной группы.', target),
  ownerTool('chat_setting_help', 'Показать справку по настройке выбранной группы.', {
    ...target,
    topic: choices('mode', 'quiet', 'greeting', 'invitation', 'extend'),
  }),
  ownerTool('set_chat_enabled', 'Включить или выключить известную группу или личный диалог.', {
    ...change,
    enabled,
  }),
  ownerTool('set_chat_mode', 'Установить режим группы.', {
    ...change,
    mode: choices('silent', 'normal', 'active'),
  }),
  ownerTool(
    'set_quiet_hours',
    'Тихие часы группы по местному времени в формате HH:mm-HH:mm или off.',
    {
      ...change,
      interval: {
        type: 'string',
        pattern: '^(off|([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9])$',
      },
    },
  ),
  ownerTool('set_greeting', 'Включить или выключить приветствия новых участников.', {
    ...change,
    enabled,
  }),
  ownerTool('set_invitation', 'Включить или выключить приглашения к анкете.', {
    ...change,
    enabled,
  }),
  ownerTool('extend_pause', 'Продлить действующую паузу самостоятельных реплик на число минут.', {
    ...change,
    minutes: integer,
  }),
  ownerTool('disable_initiative', 'Отключить самостоятельные реплики в выбранной группе.', change),
  ownerTool(
    'prepare_chat_reset',
    'Подготовить сброс выбранной беседы. Дождись решения владельца в карточке терминала.',
    selected,
  ),
  tool('owner_request_status', 'Узнать исход ранее запрошенного действия по его ключу.', { key }, [
    'key',
  ]),
  ownerTool('grant_admin', 'Назначить обычного администратора после проверки участия.', {
    ...change,
    userId: group,
  }),
  ownerTool('remove_admin', 'Снять обычное назначение администратора группы.', {
    ...change,
    userId: group,
  }),
  ownerTool('restore_admin_rights', 'Отменить действующий отзыв прав.', {
    ...change,
    userId: group,
  }),
  ownerTool(
    'prepare_admin_revoke',
    'Запросить карточку отзыва защищённых прав. Владелец вводит причину в карточке.',
    { ...change, userId: group },
  ),
  ownerTool('admin_audit', 'Передать закрытый аудит отзыва в терминал владельца.', {
    ...change,
    userId: group,
  }),
  ownerTool(
    'missing_admins',
    'Беседы без доступных администраторов и беседы с неизвестным присутствием.',
    {},
  ),
  ownerTool(
    'recover_admin',
    'Восстановить администратора, когда подтверждено отсутствие администраторов.',
    { ...change, userId: group },
  ),
  ownerTool('retry_recovery', 'Повторить доставку результата прежней операции восстановления.', {
    requestId: key,
    operationId: integer,
  }),
  ownerTool(
    'prepare_history_clear',
    'Показать владельцу число записей и запросить очистку локальной истории выбранной группы.',
    change,
  ),
  ownerTool(
    'personal_export',
    'Передать владельцу файл с его данными в выбранном диалоге через закрытый терминал.',
    change,
  ),
  ownerTool(
    'disable_profile',
    'Отключить профилирование самого владельца в выбранном диалоге.',
    change,
  ),
  ownerTool(
    'prepare_personal_deletion',
    'Подготовить карточку удаления данных самого владельца в выбранном диалоге.',
    change,
  ),
  ownerTool('deletion_status', 'Показать владельцу статус удаления его данных.', target),
  ownerTool(
    'report_mention',
    'Сообщить о своём упоминании в выбранном сообщении после удаления данных.',
    { ...change, messageId: integer },
  ),
  ownerTool('disputed_records', 'Показать номера спорных записей выбранного диалога.', target),
  ownerTool('resolve_dispute', 'Оставить или удалить конкретную спорную запись.', {
    ...change,
    messageId: integer,
    decision: choices('keep', 'erase'),
  }),
  ownerTool(
    'update_notice',
    'Выпустить существенную версию общего уведомления о персональных данных. Текст до 2048 байт UTF-8.',
    { requestId: key, text: { type: 'string', minLength: 1, maxLength: 2048 } },
  ),
];
