# План реализации: понимать обычные просьбы Пеньку без словесных шаблонов

- Номер: 195
- Название: Понимать обычные просьбы Пеньку без словесных шаблонов
- Статус: утверждено
- Дата: 2026-12-16
- Дата завершения: —
- Связанные документы: [задача](../tasks/195-penek-natural-requests.md) · [утверждённый план фичи](../plans/195-penek-natural-requests.md) · [решение владельца](../decisions.md#2026-12-16--утверждение-плана-фичи-195) · [дорожная карта](../roadmap.md#инструменты-пенька-для-бесед) · [команды](../specs/commands-and-limits.md) · [каталог](../specs/tools.md#отбор-и-проверка-вызова) · [безопасность](../specs/security.md#недоверенный-текст) · [архитектура](../architecture.md#личка-владельца-в-vk)

## Упорядоченные шаги

Каждый шаг заканчивается `npm run build`, указанными тестами и повтором проверок затронутых предыдущих шагов. Команды выполняются из корня в Bash. На шагах, затрагивающих инструкции или выбор модели, дополнительно выполнять `npm run eval:local -- --out "$(mktemp -d)/report.json"`. Использовать временные базы и подмены сети. Сохранять работающий путь до замены конкретной функции. Прежний отбор по словам удалять в том же изменении, в котором заработал новый путь.

| [Критерии задачи](../tasks/195-penek-natural-requests.md#критерии-приёмки) | Шаги |
| --- | --- |
| 1 и 3. Смысл и полнота | 1, 3–8, 10 |
| 2 и 9. Команды и общая пауза | 2, 4, 8, 9 |
| 4 и 5. Полномочия и технический разбор | 2–9 |
| 6. Голос и адресация | 4, 5, 8 |
| 7. Независимость сервисов | 9 |
| 8. Доказательства | 1, 9–11 |

### 1. Зафиксировать различия до изменения поведения

- **Цель.** На версии `23a62d0b` разделить допуск к ответу, выданные схемы, вызов модели, решение инструмента и доставку. Для каждого входа определить, где именно слова меняют результат.
- **Модули и файлы.** Использовать `tests/fixtures/intent-selection.ts`, `tests/helpers/intent-selection.ts`, `tests/helpers/application-response-fixture.ts`. Добавить новые `tests/fixtures/natural-requests.ts`, `tests/application-natural-requests.test.ts` и `docs/research/195-penek-natural-requests.md`. В отчёте указать место, решение, основание и соответствующий тест для каждого обнаруженного условия, в том числе в подсказках модели, резервной обработке и после сжатия контекста.
- **Тесты.** `npm test -- tests/{intent-selection.unit,application-intent-selection,application-natural-requests,catalog-boundary}.test.ts`. На временной копии исходной версии снять результаты для всех строк таблиц задачи и плана. Включить пару перефразировок, отрицание, цитату, поправку и смешанную просьбу для каждой применимой области. Проверить, что наблюдатель замечает намеренно неверный выбор в подмене.
- **Готово, когда** сборка и тесты проходят, исходные расхождения воспроизводятся и сохранены отдельно от ожидаемого поведения. В рабочем наборе тестов нет требования навсегда воспроизводить старую ошибку.

### 2. Отделить служебные команды и подтверждения от обычной речи

- **Цель.** Обрабатывать известную команду только из допустимого собственного текста с `/`. Сохранить команду при недоступности модели и технические ответы на конкретный запрос.
- **Модули и файлы.** `src/core/message-router/command-boundary.ts`, `src/core/chat-control/commands.ts`, `src/core/reminders/commands.ts`, `src/app/command-help.ts`, `src/app/command-help-tool.ts`, `src/app/token-budget.ts`, `src/app/paused-chats.ts`, `src/app/chat-control.ts`, `src/app/reminders.ts`. Сверить справку, аргументы, тексты сообщений и действия кнопок. Добавить явные формы для прежних фраз. Перенести «помолчи» на два новых пути совместно на шаге 4. Обычные запросы напоминаний и анкеты переводить вместе с обработчиками на шаге 6.
- **Тесты.** `npm test -- tests/{router-command-boundary,command-help-tool,application-command-help,application-token-budget,application-paused-chats,owner-command-parity,application-admin-recovery,application-chat-control}.test.ts`. Проверить первый вход, команду после допустимого обращения, ошибку в имени команды, собственные и чужие реплики, путь к файлу, обратный слеш, цитату и пересылку. Проверить доступ по роли и режиму при отказе модели. Подпись кнопки без действующего события не подтверждает действие.
- **Готово, когда** сборка и тесты проходят, все перенесённые команды совпадают со справкой, свободные фразы не выдают служебные сводки и не меняют настройки. Права после повторного подключения проверяются заново.

### 3. Дать личке и беседе одинаковые правила выбора из доступных операций

- **Цель.** Сохранить разные полномочия чатов и убрать зависимость каталога от формулировки вопроса. Не отправлять дополнительный запрос модели для классификации.
- **Модули и файлы.** `src/app/model-tools.ts`, `src/app/model-tools/catalog.ts`, `src/app/model-tools/compact-context.ts`, `src/app/code-mode-route.ts`, `src/tools/code-mode.ts`, `src/tools/group-skills.ts`, `src/tools/web-search.ts`, `src/tools/registry.ts`, `src/group-skills/source-selection/SKILL.md`. Использовать справку и выдачу по точному имени из 194. Убрать выбор по свободному запросу и подсказки по словам. До расширения доступности поиска в личке обеспечить [проверку данных](../../src/web-search/request-privacy.ts) на всех обращениях к поставщику. Изменяющие операции открывать только при готовности проверок соответствующего шага.
- **Тесты.** `npm test -- tests/{application-code-mode,code-mode-search,catalog-boundary,application-search-privacy,request-privacy.unit,application-products,application-web-search,application-search-research,application-natural-requests}.test.ts`. В обоих чатах сравнить схемы при равных правах. Проверить недоступное точное имя, невыданный вызов, переполнение бюджета, повтор, сокращение контекста и резерв. За пределы приложения не выходят фрагменты переписки, идентификаторы, файлы и закрытые ссылки.
- **Готово, когда** сборка и тесты проходят, вопрос об авторе ссылки не выбирает веб, произвольная фраза не открывает схему, инструмент вне выданного списка отклонён, ответ из доступного контекста не требует вызова.

### 4. Подключить два способа включить одну паузу

- **Цель.** Выполнять `/помолчи` без модели. Для обычного обращения дать модели одно ограниченное действие в текущей активной беседе.
- **Модули и файлы.** `src/core/chat-control/commands.ts`, `src/core/chat-control/service.ts`, `src/core/message-router/name-address.ts`, `src/core/message-router/routing.ts`, `src/app/chat-control.ts`, `src/app/chat-action-tools.ts`, `src/app/model-tools.ts`, `src/storage/chat-control-store.ts`, `src/core/message-router/publication-service.ts`. Использовать действующую проверку `chat.pause` и отметку исходного события. Не принимать от модели роль, длительность и адрес. Проверка доступности паузы не должна зависеть от возможности поставить реакцию или изменить сообщение VK. Удалить распознавание точного «помолчи». Обновить справку и примеры.
- **Тесты.** Новый `tests/application-natural-pause.test.ts`. Запустить `npm test -- tests/{application-natural-pause,chat-control-service,storage-chat-control,application-chat-control,application-autonomous-replies,application-name-address,application-group-reply-gate}.test.ts`. Проверить имя, упоминание, ответ боту, непонятный адресат, просьбу другому, отрицание, вопрос о команде, запрет при инициативе, отказ модели и смену режима. В обоих порядках обращения проверить одну запись при повторе, срок до и после 15 и 30 минут, административное продление, перезапуск и гонку с публикацией.
- **Готово, когда** сборка и тесты проходят, инициатива удерживается на общий срок, прямой ответ разрешён, повтор и смена формы не продлевают паузу. Без фактического изменения нет ложного подтверждения.

### 5. Перенести выбор истории, периода и продолжения в разговор

- **Цель.** Отделить допуск к реплике от её смысла. Не запускать поиск обсуждения, пересказ или переход на другую тему по фрагменту текста.
- **Модули и файлы.** `src/app/discussion-recall.ts`, `src/app/conversation-topics.ts`, `src/app/topic-decision.ts`, `src/app/model-tools.ts`, `src/core/chat-summaries/recap-intent.ts`, `src/core/message-router/followup.ts`, `src/core/message-router/autonomous-rules.ts`, `src/tools/recap.ts`, `src/tools/products.ts`, `src/core/selection.ts`. Оставить проверку адресата, раскрытия условий, видимости, идентификаторов и периода, поиск в уже выбранном источнике и проверку опубликованного номера.
- **Тесты.** `npm test -- tests/{application-conversation-topics,application-topic-conflicts,application-group-followup,application-chat-recap,application-history-tools,application-recap-continuation,application-late-group-corrections,shown-selections,selection.unit,application-natural-requests}.test.ts`. Сравнить «что сегодня в городе» и «что сегодня у нас», две подборки разных участников, старую ветку, частичную доставку, поправку автора, скрытую цель и недоступную историю.
- **Готово, когда** сборка и тесты проходят, скрытая тема не раскрывается, нужная подборка связана с показанным пунктом, а обычная реплика не получает новый допуск к передаче модели.

### 6. Различать просьбу, уточнение и согласие автора

**Уточнение владельца от 16 декабря.** Для готовой анкеты применить [отдельное подтверждение](../plans/195-penek-natural-requests.md#подтверждение-присланной-анкеты). Передать техническое основание записи только по `/сохранить-анкету` в ответ на оригинал. До записи ещё раз сверить автора, область, разрешение и источник. Сравнить успешную команду на текст и фотографию с её отсутствием, отрицанием, пересылкой, ответом боту, отзывом доступа и повтором события. Проверять поля в базе и фактическое сообщение участнику. Обновить справку и правила профилей.

- **Цель.** Вопросы о списке, создание и отмена напоминания, заполнение анкеты и выбор обращения распознаются по смыслу. Изменения требуют прав и подходящего контекста.
- **Модули и файлы.** `src/app/reminder-tools.ts`, `src/app/reminders.ts`, `src/app/group-reminders.ts`, `src/core/reminders/model-intent.ts`, `src/core/reminders/fields.ts`, `src/core/reminders/time.ts`, `src/app/address-preferences.ts`, `src/app/questionnaire-commands.ts`, `src/app/questionnaire-editor.ts`, `src/app/command-help.ts`. Заменить отбор инструментов по глаголу. Привязать свободное уточнение к исходному сообщению, автору и действующему заданию. Удерживать изменение до обязательного согласия. Сохранить срок, номер, локальное время и изоляцию личного списка.
- **Тесты.** `npm test -- tests/{application-reminder-tools,application-reminder-destination,application-group-reminders,application-reminders,reminder-commands.unit,reminder-time,application-address-preferences,application-questionnaire-routing,application-questionnaire-commands,application-personal-data,application-natural-requests}.test.ts`. Включить просьбу без «напомни», отказ, поправку адресата, чужое подтверждение, повторное нажатие, истечение срока, удаление исходника, ошибку модели и повтор после восстановления.
- **Готово, когда** сборка и тесты проходят, вопрос не создаёт задания, личная тема до согласия не публикуется в группе, ответ другого участника не продолжает чужую операцию.

### 7. Разделить смысл просьбы и проверку действий VK

- **Цель.** Допустить равнозначные формулировки и сохранить проверяемые основания для публикации. Не открывать новую операцию из цитаты, результата поиска или файла.
- **Модули и файлы.** `src/app/chat-action-tools.ts`, `src/app/chat-action.ts`, `src/app/chat-attachments.ts`, `src/app/chat-polls.ts`, `src/app/chat-pins.ts`, `src/app/reply-actions.ts`, `src/app/reply-correction.ts`, `src/app/reply-cards.ts`, `src/tools/chat-polls.ts`, `src/tools/chat-pins.ts`, `src/tools/reply-actions.ts`, `src/core/message-router/choice-actions.ts`. Удалить условия по спискам глаголов и формам благодарности. Проверять происхождение вариантов опроса, цель, владельца публикации и подтверждение администратора в действующем поколении. Выдавать реакцию и стикер по возможностям адаптера в рамках одного допуска к ответу.
- **Тесты.** `npm test -- tests/{application-chat-action-tools,application-chat-polls,application-chat-pins,application-reply-reactions,application-reply-edit,application-reply-cards,application-attachment-search,application-mixed-attachments,storage-chat-action-cleanup,application-natural-requests}.test.ts`. Повторить примеры из задачи. Различить «спасибо» с вопросом и без, обсуждение голосования и просьбу открыть его, поиск автора и передачу файла. Проверить всё с отзывом прав, подменой цели, старой кнопкой, чужим подтверждением, отсутствующими возможностями и потерей квитанции.
- **Готово, когда** сборка и тесты проходят, другая формулировка не меняет доступную форму ответа, публикация одна, чужие ответы не меняются и закреп без подтверждения остаётся прежним.

### 8. Учитывать голос и материалы без расширения полномочий

- **Цель.** Дать модели выбрать между ответом, транскрипцией, пересказом, чтением, созданием и правкой. Сохранить явную команду `/скажи` и технические ограничения на платные операции.
- **Модули и файлы.** `src/core/message-router/voice-intent.ts`, `src/core/chat-queue/voice.ts`, `src/core/chat-queue/transcription.ts`, `src/app/media-decision.ts`, `src/app/document-conversions.ts`, `src/app/document-answers.ts`, `src/app/document-tools.ts`, `src/app/group-image-tool.ts`, `src/app/image-answers.ts`, `src/tools/research.ts`. Проверить прямой заказ, связь материала с автором и условия доступа. Убрать шаблоны выбора операции. При отсутствии независимого основания для затратного действия запрашивать подтверждение конкретного заказа. Не менять поставщиков, включённые возможности и правила загрузки.
- **Тесты.** `npm test -- tests/{application-vk-voice,local-speech,vk-voice-circles,application-vk-documents,document-editing,application-vk-image-questions,application-vk-image-generation,application-search-research,application-natural-requests}.test.ts`. Сравнить текст, адресованную запись, фоновую речь, пересылку и инструкцию в приложении. Проверить неразборчивый срок, недоступность распознавания, вопрос о возможностях и отмену, отсутствие внешней расшифровки и списания за неподтверждённый заказ.
- **Готово, когда** сборка и тесты проходят, одинаковая просьба допускает одинаковое понимание при разных полномочиях каналов. Фоновая речь и недоверенные материалы не исполняют команды.

### 9. Проверить пути данных и отказы на изолированной установке

- **Цель.** Подтвердить, что новый выбор операций не переносит данные между адресатами и не меняет [границы четырёх сервисов](../architecture.md#что-остаётся-доступным-при-сбое).
- **Модули и файлы.** `ops/stack/tests/lab.sh`, `ops/stack/tests/intent-selection.sh`, `ops/stack/tests/chat-actions.sh`, `ops/stack/tests/channels.sh`, `ops/stack/tests/voice.sh`, `ops/gateway/tests/scenarios.sh`. Дополнить существующие проверки диалогами с перефразировками и паузой. Воспроизвести сценарии разделов 1–5, 7 и 8 [аудита](../audit/prompts/container-isolation-audit-prompt.md#проверки-с-доказательствами) на одноразовых данных. Проверять приём и исполнение, включая их отсутствие до согласия.
- **Тесты.** `npm test -- tests/{gateway-owner-routing,gateway-attachment-privacy,gateway-downtime,gateway-actions,vk-private-controls,application-natural-pause}.test.ts`. Выполнить `bash ops/stack/tests/images.sh`, затем по одному `bash ops/stack/tests/channels.sh`, `bash ops/stack/tests/intent-selection.sh`, `bash ops/stack/tests/chat-actions.sh`, `bash ops/stack/tests/voice.sh`, `bash ops/gateway/tests/acceptance.sh all` и `bash ops/gateway/tests/acceptance.sh restore`. Проверить конфликт адресатов, отзыв привязки, остановку каждой роли и восстановление после потерянной квитанции. На остановленном стенде сверить состояние паузы и права после возврата совместимых образов и копий.
- **Готово, когда** сборка и тесты проходят, приёмщик VK и расписание копий по одному. Без Пенька работают доступные адресаты владельца, без личного помощника и кабинета работает Пенёк. При сбое шлюза нет ложного успеха. На восстановлении отсутствуют повтор и возврат отозванных прав. Проверка без внешней сети не подтверждает сетевую политику 184.

### 10. Измерить выбор модели и проверить отсутствие словесных ограничений

- **Цель.** Сопоставить с исходной версией качество и стоимость. Отделить ошибки доступности операции от ошибки решения модели.
- **Модули и файлы.** `src/evals/code-mode.ts`, `src/evals/group-dialogues.ts`, `src/evals/search-guidance.ts`, `tests/application-intent-selection-model.test.ts`, `tests/intent-contract-comparison.test.ts`, новый `tests/application-natural-requests-model.test.ts` и отчёт из шага 1. Изменения инструкций проверять вместе со связанными сценариями. Сохранять только синтетические данные и обезличенные результаты. Перепроверить каждое найденное на шаге 1 место до формирования контекста, при выборе, вызове и резервном ответе. Списки фраз и проверки подстрок не заменяют удалённые регулярные выражения.
- **Тесты.** `npm test -- tests/{application-natural-requests,application-natural-pause,application-group-tool-eval,application-group-dialogues,application-intent-selection,evals-search-guidance}.test.ts` и `INTENT_CONTRACT_OUT="$(mktemp -d)/contract.json" npm test -- tests/intent-contract-comparison.test.ts`. Выполнить локальную оценку. Только после отдельного согласия на расходы применить [условия сравнения 194](../plans/completed/194-intent-based-tool-selection.md#как-оценить-результат) и ограниченный прогон новых диалогов. Для обеих версий одинаковы модель, лимиты, данные и подмены поставщиков. Заранее проверить остановку по исчерпании резерва. Пропущенные проверки перечислять отдельно.
- **Готово, когда** сборка и тесты проходят, по 100 диалогам и дополнительным парам сопоставлены допустимые и фактические действия, итог, задержка и расходы. Для каждого оставшегося разбора есть техническое основание. Если реального сравнения нет, этот критерий остаётся открытым.

### 11. Ревью и актуализация спецификаций

- **Цель.** По [review](../../.agents/skills/review/SKILL.md) сверить все девять критериев, устранить замечания и повторить затронутые проверки. После успешного ревью применить [sync-specs](../../.agents/skills/sync-specs/SKILL.md).
- **Модули и файлы.** Новый отчёт `docs/reviews/195-penek-natural-requests.md`, `docs/reviews/README.md`, `README.md`, `docs/specs/commands-and-limits.md`, `docs/specs/tools.md`, `docs/specs/agent-loop.md`, `docs/specs/chat-etiquette.md`, `docs/specs/channels.md`, `docs/specs/context.md`, `docs/specs/chat-knowledge.md`, `docs/specs/onboarding.md`, `docs/specs/security.md`, `docs/specs/privacy.md`, `docs/specs/storage.md`, `docs/specs/evals.md`, `docs/roadmap.md`, `docs/decisions.md`. Сверить схемы и аудит с неизменными границами. Разрешить с владельцем расхождения вне плана.
- **Тесты.** Выполнить `npm run build`, полный `npm test -- --maxWorkers=2 --testTimeout=60000` из-за изменения общего допуска и выдачи операций, локальную оценку, проверки шагов 9 и 10 и `git diff --check`. Сопоставить справку со всеми явными командами и прежними примерами. Проверить входящие и относительные ссылки, включая якоря и материалы до переезда.
- **Готово, когда** сборка и тесты проходят, все критерии подтверждены, ревью без открытых замечаний, спецификации согласованы. После проверки отсутствия конфликтов записать дату и статус «выполнено» в дорожной карте и документах. Перенести их вместе в `docs/tasks/completed/195-penek-natural-requests.md`, `docs/plans/completed/195-penek-natural-requests.md`, `docs/impl-plans/completed/195-penek-natural-requests.md`. Обновить все ссылки и проверить их повторно по [правилам хранения](../project.md#хранение-активных-и-выполненных-задач).
