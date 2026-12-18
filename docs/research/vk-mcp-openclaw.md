# MCP для ВКонтакте и каналы OpenClaw

15 декабря 2026 года · [Каналы OpenClaw](#channels) · [Серверы и инструменты](#catalog) · [Сравнение с правами VK](#matrix) · [Проверка реакций](#emoji) · [Что взять для проекта](#ideas)

**Владелец уже может обмениваться сообщениями и файлами с OpenClaw через наше сообщество.** Если хочется, чтобы агент мог по поручению читать непрочитанные диалоги сообщества или отвечать от его имени другим людям, это требует отдельных прав. Для почты сообщества полезнее всего изучить [bulatko](#inbox), для поиска вложений — [vk-messenger-mcp](#personal), для правок и реакций — [плагин OpenClaw](#channels) и [канал Claude Code](#claude). Целиком подключать эти проекты к рабочему сообществу сейчас не рекомендую.

## Что есть в нашей установке

В работающем контейнере OpenClaw 2026.12.7 проверены имена серверов, активные плагины, каналы и каталоги расширений. В конфигурации один MCP-сервер [`vkbot` с 38 операциями](penyok-vk-tools.md#vkbot). Он управляет Пеньком. Отдельного MCP для переписки VK в этом профиле нет. Из плагинов разрешены `opencode-go` и `awesome-vk-private`. Раздел отдельных каналов VK не настроен. В установленном образе и в соседней копии исходников OpenClaw `717efdcff` отдельный штатный модуль VK не обнаружен.

- **Личка владельца.** [VK Gateway](../architecture.md#личка-владельца-в-vk) определяет адресата. [Плагин лички](../../ops/openclaw/private-bridge/index.mjs#L66) принимает адресованные OpenClaw обращения и [передаёт ответы и файлы](../../ops/openclaw/private-bridge/turn.mjs#L161). Старые сообщения других помощников и файлы других людей не становятся общим почтовым ящиком.
- **Инструмент для агента.** [MCP в OpenClaw](https://docs.openclaw.ai/tools/mcp) позволяет агенту обращаться к отдельно подключённому серверу. Конкретный сервер определяет, доступны ли история, отправка, файлы или приём событий. Наличие `send_message` само по себе не обеспечивает поступление новых реплик.
- **Канал связи.** [Каналы OpenClaw](https://docs.openclaw.ai/channels) получают события и доставляют ответы. У некоторых сторонних реализаций есть собственный Long Poll. Для текущего сообщества [единственный получатель и держатель ключа](../architecture.md#границы-доступа) — VK Gateway. Подключение второго получателя обходит общие правила выбора адресата, проверки согласия и учёта доставки.

<a id="channels"></a>

## Два сторонних канала OpenClaw

| Проект | Что получает собеседник | Что полезно нам |
| --- | --- | --- |
| [pfrankov/openclaw-vk](https://github.com/pfrankov/openclaw-vk/blob/8fd06b44a352d8f38729b5075278c1f0bfb89d07/README.md#L1) | Личка и групповые беседы, ответы с цитатой в группе, фото, документы, голосовые, входящие точки на карте. [Кнопки вопроса](https://github.com/pfrankov/openclaw-vk/blob/8fd06b44a352d8f38729b5075278c1f0bfb89d07/src/channel.ts#L343), [статусные реакции](https://github.com/pfrankov/openclaw-vk/blob/8fd06b44a352d8f38729b5075278c1f0bfb89d07/src/reactions-controller.ts#L12) и [обновляемое сообщение о ходе работы](https://github.com/pfrankov/openclaw-vk/blob/8fd06b44a352d8f38729b5075278c1f0bfb89d07/README.md#L158). | Для долгих запросов можно показать один обновляемый статус. У плагина есть [отправка и снятие реакций, редактирование](https://github.com/pfrankov/openclaw-vk/blob/8fd06b44a352d8f38729b5075278c1f0bfb89d07/src/send.ts#L1863). Это внутренние возможности канала. Готовый набор MCP-команд модели из них не следует. У плагина [собственный приём событий](https://github.com/pfrankov/openclaw-vk/blob/8fd06b44a352d8f38729b5075278c1f0bfb89d07/src/monitor.ts#L312). |
| [Perevalov/openclaw-vkbots-plugin](https://github.com/Perevalov/openclaw-vkbots-plugin/blob/759891f4e3b45fcbe4ef09ef1fb51d25ad435e09/README.md#L64) | Привязка по коду, список разрешённых пользователей, личные сообщения боту сообщества и текстовые ответы. В проверенной версии нет входящих групповых бесед. | Простой ориентир для лички с отдельным ботом. Заменять им разделение Пенька, OpenClaw и Codex в общей личке не стоит. Использует собственный Long Poll. |

Для сравнения у нас [вход в OpenClaw и разрешения](../../compose.yaml#L120) организованы внутри существующего стека. Установка стороннего канала с ключом этого же сообщества изменила бы согласованную границу. VK Teams, VK Workspace, MAX и рекламные серверы решают другие задачи и ниже не учитываются.

<a id="catalog"></a>

## Какие есть MCP и что они дают

Имена инструментов и методов разделены. Один MCP-инструмент может вызывать множество методов VK. Иногда клиенту доступны только разрешённые его ключом действия. Отдельно отмечены проекты для аккаунта человека и сервисы, у которых удалось проверить лишь публичное описание.

<a id="inbox"></a>

### Почта сообщества

| Проект | Конкретные инструменты | Что интересно и где предел |
| --- | --- | --- |
| [bulatko/vk-mcp-server](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/src/index.js#L1002) | `vk_messages_get_conversations`, `vk_messages_get_history`, `vk_messages_send`, `vk_messages_mark_as_read`, `vk_events_listen`, `vk_events_get`. Для отправки есть текст, готовые идентификаторы вложений и ответ на сообщение. | Фильтры непрочитанных, важных и оставшихся без ответа диалогов. [`community_inbox`](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/src/index.js#L2061) — готовая инструкция для разбора почты и подготовки черновиков. [Инструменты зависят от типа ключа](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/src/index.js#L560). Эти шесть предназначены для сообщества. [Запуск прослушивания](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/src/index.js#L1716) может менять настройки Long Poll и [начинает свой опрос](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/src/events.js#L71). |
| [alexfisenkov/vk-mcp](https://github.com/alexfisenkov/vk-mcp/blob/1ca3b0b4be8cbe7ce23984f3d209416107440554/src/server/tools.ts#L15) | `vk_conversations_get`, `vk_history_get`, `vk_message_plan`, `vk_message_edit_plan`, `vk_plan_write`, `vk_execute_write`, `vk_operation_status`. Через `vk_search_methods`, `vk_describe_method` и `vk_read` доступны в том числе поиск сообщений и вложений. | В коде 50 имён MCP и [100 методов VK](https://github.com/alexfisenkov/vk-mcp/blob/1ca3b0b4be8cbe7ce23984f3d209416107440554/src/catalog/methods.json#L460), из них 11 про сообщения. Для [записи](https://github.com/alexfisenkov/vk-mcp/blob/1ca3b0b4be8cbe7ce23984f3d209416107440554/README.md#L47) нужны разрешение и подтверждение конкретного запроса. [При неопределённом исходе](https://github.com/alexfisenkov/vk-mcp/blob/1ca3b0b4be8cbe7ce23984f3d209416107440554/src/vk/runtime.ts#L76) нет автоматического повторения. Это полезно для отправки от имени владельца. |
| [theYahia/vk-mcp](https://github.com/theYahia/vk-mcp/blob/0f83095f453faa1e188153b8c75d31731841fe6c/src/index.ts#L21) | `get_wall`, `post_wall`, `search_posts`, `get_user`, `get_groups`, `get_friends`, `send_message`, `get_stats`. | Из восьми инструментов к диалогу относится [отправка текста и готового вложения](https://github.com/theYahia/vk-mcp/blob/0f83095f453faa1e188153b8c75d31731841fe6c/src/tools/messages.ts#L4). Нет чтения истории или приёма событий среди этих восьми. Набор разрешений различается по методам. |

У bulatko в [описании](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/README.md#L51) указано 25 инструментов, а в проверенном [реестре исходников](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/src/index.js#L834) и [манифесте](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/manifest.json#L1) по 28 имён. Перед выдачей выполняется [фильтрация](https://github.com/bulatko/vk-mcp-server/blob/b00d9083a4cb910e959a79cbd2d5301cb7c6c4fb/src/index.js#L618). Считать число из описания гарантированным набором на реальном ключе нельзя.

<a id="claude"></a>

### Ответы, правки и вложения

| Проект | Что даёт | Ограничение |
| --- | --- | --- |
| [nazbav/claude-code-vkontakte-channel](https://github.com/nazbav/claude-code-vkontakte-channel/blob/65cb71c846a70c4e6c54b6765882076368a2fa13/server.ts#L492) | Четыре MCP-инструмента. `reply` отправляет текст, фото и файлы, `edit_message` правит сообщение, `react` ставит реакцию, `download_attachment` получает вложение. Есть [кнопки решений](https://github.com/nazbav/claude-code-vkontakte-channel/blob/65cb71c846a70c4e6c54b6765882076368a2fa13/server.ts#L910) и работа в группах по обращению. | Это [канал для Claude Code](https://github.com/nazbav/claude-code-vkontakte-channel/blob/65cb71c846a70c4e6c54b6765882076368a2fa13/README.md#L7) с собственным приёмом событий и уведомлениями Claude. Нельзя считать его готовым каналом OpenClaw. Удачный пример короткого перечня инструментов. |
| [Grigory-Rylov/mcp-vk-files](https://github.com/Grigory-Rylov/mcp-vk-files/blob/7945a054121e30017de45d0306ff778671e9c3bd/main.go#L225) | `send_file` отправляет документ, `send_audio` — голосовое. Есть выбор получателя и подпись. | Использует ключ бота и файлы, доступные этому процессу. [Отправка голосового](https://github.com/Grigory-Rylov/mcp-vk-files/blob/7945a054121e30017de45d0306ff778671e9c3bd/vk.go#L276) использует `audio_message`. Наш [собственный путь](../specs/channels.md#голосовые-сообщения-vk) уже покрывает основную задачу. |

<a id="personal"></a>

### Работа от имени человека

| Проект | Перечень | Применимость |
| --- | --- | --- |
| [kundalini123/vk-messenger-mcp](https://github.com/kundalini123/vk-messenger-mcp/blob/1cb77b306e8c37737cba22c0ba816c9ce82e167d/execution/vk_mcp.py#L32) | 11 инструментов. `status`, `chats`, `history`, `pinned`, `updates`, `search`, `files`, `download`, `export`, `send`, `forward`. У `files` есть фильтры по виду, автору, периоду и запросу. У `send` есть ответ на сообщение, передача оригинала как документа и идентификатор запроса для защиты от дублей. | Личная сессия. [Платформа проекта](https://github.com/kundalini123/vk-messenger-mcp/blob/1cb77b306e8c37737cba22c0ba816c9ce82e167d/README.md#L3). Авторы заявляют поддержку macOS на Apple Silicon. В текущем контейнере Linux эта конфигурация не проверена. `pinned` показывает закрепы. Поставить или снять закреп этим инструментом нельзя. Для Пенька интересны фильтры с ограничением на один чат. |
| [thisloginalsotaken/vk-mcp](https://github.com/thisloginalsotaken/vk-mcp/blob/f69471442bd846930f4d37f964e0e922933f098d/README.md#L57) | [`vk_list_conversations`, `vk_get_history`, `vk_get_attachment_image`, `vk_list_communities`](https://github.com/thisloginalsotaken/vk-mcp/blob/f69471442bd846930f4d37f964e0e922933f098d/extension/tools.js#L23) и [`vk_bridge_status`](https://github.com/thisloginalsotaken/vk-mcp/blob/f69471442bd846930f4d37f964e0e922933f098d/plugins/vk-chats/bridge/bridge.mjs#L153). | Чтение через расширение в авторизованном браузере, включая доступную почту сообществ. Нет отправки. Полезная идея — показать список вложений и получать только выбранную картинку. Личную браузерную сессию Пеньку не передавать. |

**Разница для владельца.** Общаться с OpenClaw в личке бота, просить ответить от имени сообщества и давать доступ к личным перепискам пользователя — три разных разрешения. В личном канале владельца сейчас используется первое. Подключение второго или третьего не подразумевается этим исследованием.

### Широкие каталоги VK

- [ssm82/full-vk-mcp](https://github.com/ssm82/full-vk-mcp/blob/be6c21d6b6f701494840f139ae51574d87eba85a/src/profiles.js#L105) формирует инструменты по схеме VK. Профиль `messenger` включает раздел `messages` в режиме `all`, дополнительно `users.get` и `photos.getMessagesUploadServer`. Из сообщений исключены `deleteConversation`, `deleteChatPhoto` и `removeChatUser`. Остаются в том числе отправка, изменение, **удаление отдельных сообщений**, реакции и закрепы. [Правила формирования имён](https://github.com/ssm82/full-vk-mcp/blob/be6c21d6b6f701494840f139ae51574d87eba85a/src/tool-registry.js#L3) дают, например, `vk_messages_get_history_attachments`, `vk_messages_send_reaction` и `vk_messages_pin`. Этот профиль не ограничен чтением.
- [ilyautov/vk-mcp-ru](https://github.com/ilyautov/vk-mcp-ru/blob/bfbeae72c83866e7331632eb6de499d7a0643e7f/README.md#L96) предлагает искать метод через `vk_search_methods`, изучать через `vk_describe_method` и обращаться через `vk_call_method`. В [каталоге](https://github.com/ilyautov/vk-mcp-ru/blob/bfbeae72c83866e7331632eb6de499d7a0643e7f/vk_mcp/endpoints.yaml#L1727) 373 описания методов, из них 48 в `messages`, включая 21 чтение, 22 записи и 5 разрушительных операций по классификации проекта. Число описаний отличается от числа инструментов, видимых модели. Для Пенька интересна выдача подробностей по запросу. Аналогичный принцип уже есть в [отборе инструментов](../specs/tools.md#отбор-и-проверка-вызова).
- [SCom-82/vk-community-mcp](https://github.com/SCom-82/vk-community-mcp/blob/5cc970a4584ea9b0c1e62c0bc98635776bb58495/src/tools/index.ts#L3) больше подходит для управления площадкой. Например, [`vk_mentions_get`, `vk_news_search`, `vk_stats_get`, `vk_post_reach`](https://github.com/SCom-82/vk-community-mcp/blob/5cc970a4584ea9b0c1e62c0bc98635776bb58495/README.md#L101) относятся к упоминаниям, публикациям и статистике. В списке подключённых модулей отдельный раздел переписки не найден.

### Внешние сервисы

По [документации LidFly](https://lidfly.ru/docs/vkontakte) для подключённого сообщества доступны `list_conversations`, `get_conversation`, `send_message`. Интересны чтение истории без отметки прочтения, ответы с фото и кнопками, передача диалога человеку. [Neurly](https://www.neurly.ru/mcp/vk) описывает `vk_conversations` для обзора диалогов, `vk_post_comments`, `vk_group_stats` и `vk_post_reach` для работы с сообществом. Возможности здесь приведены по заявлениям сервисов. Авторизация не выполнялась. Передавать внешний доступ к ключу нашего сообщества или содержимому переписки ради этих функций не предлагается.

<a id="matrix"></a>

## Сравнение с типом ключа сообщества

Сопоставлены имена методов в исходниках и [схеме VK 5.199](https://github.com/VKCOM/vk-api-schema/blob/333481bd082ad747d4873ef4a77f9247097eeef0/messages/methods.json#L3). Для `full-vk-mcp` воспроизведены [правила отбора](https://github.com/ssm82/full-vk-mcp/blob/be6c21d6b6f701494840f139ae51574d87eba85a/src/schema-loader.js#L253) профиля `messenger` без дополнительных фильтров и ограничения числа инструментов. Для остальных взяты перечисленные в коде методы. Считался только раздел `messages.*`. Столбец `group` означает наличие типа ключа в схеме. Фактические права сообщества, поддержка параметров и доставка требуют отдельных проверок.

| Каталог | Методов сообщений | Из них с `group` | Поиск вложений | Правка | Реакция | Закрепить и снять |
| --- | ---: | ---: | --- | --- | --- | --- |
| ilyautov | 48 | 36 | да | да | да | да |
| ssm82, профиль `messenger` | 45 | 33 | да | да | да | да |
| alexfisenkov | 11 | 11 | да | да | нет | нет |
| nazbav | 5 | 5 | нет | да | да | нет |
| bulatko | 4 | 4 | нет | нет | нет | нет |

Здесь «да» означает наличие соответствующего вызова API. У канала Claude Code в число пяти входит служебный ответ на нажатие. Его `download_attachment` получает выбранный файл, но не ищет вложения по истории. У bulatko чтение событий и подписка идут отдельно от четырёх операций почты.

**Почему число методов обманчиво.** В [`messages.send` VK](https://github.com/VKCOM/vk-api-schema/blob/333481bd082ad747d4873ef4a77f9247097eeef0/messages/methods.json#L2247) есть поля `sticker_id`, `template`, `lat` и `long`. В [описании того же метода у alexfisenkov](https://github.com/alexfisenkov/vk-mcp/blob/1ca3b0b4be8cbe7ce23984f3d209416107440554/src/catalog/methods.json#L628) этих четырёх параметров нет. У [ilyautov](https://github.com/ilyautov/vk-mcp-ru/blob/bfbeae72c83866e7331632eb6de499d7a0643e7f/vk_mcp/endpoints.yaml#L2235) перечислены координаты, без `sticker_id` и `template`. Наличие отправки текста не подтверждает поддержку стикеров и карточек. Отдельно [`polls.create`](https://github.com/VKCOM/vk-api-schema/blob/333481bd082ad747d4873ef4a77f9247097eeef0/polls/methods.json#L62) требует тип ключа `user`. [План создания опроса](https://github.com/alexfisenkov/vk-mcp/blob/1ca3b0b4be8cbe7ce23984f3d209416107440554/src/server/tools.ts#L64) не меняет это ограничение.

<a id="emoji"></a>

## Две реализации по-разному понимают одну и ту же реакцию

Из [таблицы OpenClaw-плагина](https://github.com/pfrankov/openclaw-vk/blob/8fd06b44a352d8f38729b5075278c1f0bfb89d07/src/send.ts#L1835) и [таблицы канала Claude Code](https://github.com/nazbav/claude-code-vkontakte-channel/blob/65cb71c846a70c4e6c54b6765882076368a2fa13/server.ts#L109) извлечены пары «эмодзи — номер». Убрано различие в вариантах показа одного символа сердца. Из девяти совпавших символов **шесть получили разные номера**.

| Символ | pfrankov | nazbav |
| --- | ---: | ---: |
| ❤ | 1 | 1 |
| 🔥 | 2 | 2 |
| 😂 | 3 | 4 |
| 🤣 | 3 | 4 |
| 👍 | 4 | 3 |
| 😭 | 7 | 6 |
| 😡 | 8 | 8 |
| 😄 | 11 | 4 |
| 🤔 | 12 | 7 |

[`messages.sendReaction`](https://github.com/VKCOM/vk-api-schema/blob/333481bd082ad747d4873ef4a77f9247097eeef0/messages/methods.json#L2530) принимает числовой `reaction_id`. Метод получения [набора реакций](https://github.com/VKCOM/vk-api-schema/blob/333481bd082ad747d4873ef4a77f9247097eeef0/messages/methods.json#L1663) в этой версии не указывает тип `group`. Сравнение кода не устанавливает, какая из таблиц верна. При приёмке в Test Bot важно проверить, какой значок увидел человек на конкретной реплике, что произойдёт при снятии и как ведёт себя недоступная реакция. Для незнакомого значка безопаснее сохранить смысл ответа текстом, чем автоматически поставить одобрение.

<a id="ideas"></a>

## Что взять для нашего проекта

| Приоритет | Как это выглядит | Где применить |
| --- | --- | --- |
| 1 | «Найди фото, которое Аня кидала в пятницу» → два варианта с автором и временем → «второе, оригиналом». Находить материал отдельно от скачивания и отправки. Только текущая беседа. Если оригинал недоступен, честно назвать доступную копию. | [187](../tasks/completed/187-vk-chat-tools.md). В черновик включены поиск, просмотр и отдельный запрос оригинала. |
| 2 | «Спасибо!» → одна проверенная реакция. «Время изменилось» → проверка источника и правка своего сообщения. Если ответ API потерян, сначала проверить фактический результат. | [188](../tasks/completed/188-vk-conversation-replies.md). Проверять смысл реакции, актуальность версии и сохранность вложения. У [alexfisenkov](https://github.com/alexfisenkov/vk-mcp/blob/1ca3b0b4be8cbe7ce23984f3d209416107440554/src/vk/runtime.ts#L96) полезен пример разделения подготовки и исполнения. |
| 3 | Владелец просит OpenClaw выполнить длинную задачу и видит обновление одной строки «Готовлю файл» → «Файл готов». При необходимости выбора появляются кнопки. | [189](../tasks/completed/189-openclaw-vk-controls.md). Только задания и файлы OpenClaw из текущей привязки лички владельца. Показывать состояние операции без внутреннего рассуждения, секретов и вывода терминала. В группе оставить правило одного ответа. |
| 4 | «Покажи обращения, оставшиеся без ответа, и предложи черновики». Отправка только после выбора получателя и согласования конкретного текста. | Только если владелец отдельно решит открыть доступ к почте сообщества. В сегодняшнюю личку и задачи 187–190 это не входит. |

**Итог.** Пеньку и личному OpenClaw пригодятся [общие проверки в VK Gateway](../tasks/completed/190-vk-gateway-actions.md) для кнопок, прав, вложений и фактического результата отправки. Поиск, история и файлы у каждого свои. Владелец сохраняет управление Пеньком через `vkbot`. Достаточно одного получателя событий и ограниченного набора действий для каждого помощника.

### Что добавить в личку OpenClaw

В [задаче 189](../tasks/completed/189-openclaw-vk-controls.md) все действия ограничены текущей привязкой лички владельца. Ниже предложены названия для обсуждения. Они не входят в [38 установленных инструментов управления Пеньком](penyok-vk-tools.md#vkbot).

| Действие | Что увидит владелец |
| --- | --- |
| `update_progress` | Один обновляемый статус без потока сообщений. |
| `ask_user` | Конкретный вопрос с кнопками и возможностью ответить текстом на него. |
| `list_tasks` | Задания из этой лички с текущим состоянием. |
| `cancel_task` | Получена ли просьба остановить выбранную работу и подтвердилась ли остановка. |
| `find_my_files` | Выбор документа по имени, заданию и времени, без выдачи файлов терминала. |
| `send_file` | Запрошенные документы или фото с указанием, что удалось доставить. |
| `send_voice` | Голосовой ответ по просьбе владельца. |
| `notify_owner` | Уведомление о результате, проблеме или необходимости решения по своему заданию без дублирования ответа. |

## Границы проверки

Проверены действующий профиль OpenClaw, публичные исходники и документация. Ссылки на код закреплены за конкретными ревизиями. Таблица методов и сравнение реакций получены разбором исходных данных без запуска сторонних программ. Внешние серверы не устанавливались, ключи и переписка не передавались, запросов от имени сообщества и пробных сообщений не было. Текущие ограничения самого Пенька приведены в [локальных проверках](penyok-vk-tools.md#checks).
