# План реализации: восстановить управление после прерывания команды владельца

- Номер: 218
- Название: Восстановить управление после прерывания команды владельца
- Статус: выполнено
- Утверждение: [владелец подтвердил 21 декабря 2026 года](../../decisions.md#2026-12-21--начало-реализации-исправлений-кабинета-218226)
- Дата: 2026-12-21
- Дата завершения: 2026-12-21
- Проверка: [повторное ревью и приёмка](../../reviews/218-226-cabinet-fixes.md#приёмка)
- Связанные документы: [задача 218](../../tasks/completed/218-cabinet-interrupted-command.md#критерии-приёмки) · [утверждённый план фичи](../../plans/completed/218-cabinet-interrupted-command.md) · [решение владельца](../../decisions.md#2026-12-21--утверждение-планов-фич-кабинета-218226) · [замечание 1](../../reviews/072-208-cabinet-admin-owner.md#1-важное-владелец-не-может-завершить-прерванное-изменение-бюджета) · [общая проверка 217](../../tasks/completed/217-cabinet-recovery-and-reports.md#критерии-приёмки)
- Спецификации — [Беседы в личном кабинете](../../specs/commands-and-limits.md#беседы-в-личном-кабинете) · [Доступ к кабинету](../../specs/security.md#доступ-к-веб-кабинету) · [Состояние кабинета и детализация операций](../../specs/storage.md#состояние-кабинета-и-детализация-операций) · [Готовность и совместимость](../../specs/architecture.md#доступность-кабинета) · [Токен-бюджет](../../specs/storage.md#токен-бюджет-f46)

## Результат выполнения

Сверка исполнения и завершение веб-команд используют действующее владение очередью и транзакции хранилища. Для повтора сохраняется исходный запрос. [Сборка и совместная проверка](../../reviews/materials/218-226/checks.md) прошли. Ниже сохранены согласованные шаги и команды проверок.

## Упорядоченные шаги

Приоритет — восстановить управление после прерывания без повторного применения команды. Критерии 1–2 проверяются на шагах 1–4, критерий 3 на шагах 1–5, критерий 4 на шагах 2, 4 и 5. Сброс с билетом относится к [222](../../tasks/completed/222-cabinet-reset-receipt.md).

Команды приведены для запуска из корня проекта. Для [проверки границ доступа](../../audit/prompts/container-isolation-audit-prompt.md#L118) использовать изолированный стенд, синтетические данные, сессии сайта и Mini Apps, подмены VK и моделей. Для изменений TypeScript и React применять [write-project-code](../../../.agents/skills/write-project-code/SKILL.md).

### 1. Разделить ответ записи и ответ проверки статуса

- **Цель** — подготовить совместимый контракт до того, как Пенёк начнёт выдавать новый исход.
- **Модули и файлы** — `src/contracts/cabinet-bot.ts`, `backend/src/cabinet-response.ts`, `web/src/shared/api.ts` и `web/tests/chat-command.test.tsx`. Для записи оставить только `working` и `done`, для `command_status` допустить также `absent` и `interrupted`. Не менять перечень изменяющих операций.
- **Тесты** — расширить проверку типов `expectTypeOf` и проверки совместимости для всех четырёх операций. Через тестовый сокет подать прежние ответы, новый статус, ошибочный исход записи и незнакомое значение. Для неверного ответа на чтение ожидать `unavailable`, для возможной записи — `outcome_unknown`.
- **Команда проверки** — `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 tests/cabinet-version-compatibility.test.ts tests/cabinet-readiness.test.ts web/tests/chat-command.test.tsx`.
- **Готово**, когда сборка и тесты прошли, старый бот по-прежнему работает, новый исход распознаётся только при чтении, не возникает ложного успеха.

### 2. Связать исполнителя с квитанцией и владением очередью

- **Цель** — исключить одновременное выполнение одинаковой команды и запись от процесса, потерявшего владение.
- **Модули и файлы** — `src/app/service.ts`, `src/app/cabinet-bot.ts`, `src/app/cabinet-budget.ts`, `src/app/cabinet-settings.ts`, `src/app/owner-commands.ts`, `src/storage/owner-command-store.ts`. Предлагаемый новый модуль `src/app/cabinet-command-execution.ts` ведёт один реестр на экземпляр бота, независимо от перезапусков слушателя. Согласовать его с уже существующим учётом выполняющихся команд владельца. Сохранить сопоставление отпечатка до объединения повторов. Для бюджета сразу проверять текущее владение внутри транзакции завершения, вызывая проверку очереди из того же экземпляра приложения.
- **Тесты** — в новом `tests/cabinet-command-recovery.test.ts` использовать два соединения с временной БД из `tests/helpers/storage-fixture.ts`. Задержать команду после регистрации. Повтор с теми же параметрами получает её исход, подмена лимита при том же ключе отклоняется. При передаче владения второму экземпляру вернуть старый вызов из ожидания и доказать откат изменения и его квитанции.
- **Команда проверки** — `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 tests/cabinet-command-recovery.test.ts tests/queue-lease.test.ts tests/owner-command-requests.test.ts tests/owner-command-parity.test.ts tests/cabinet-management.test.ts`.
- **Готово**, когда сборка и тесты прошли, параллельные запросы дают одну операцию, старый процесс не записывает итог, остальные служебные команды владельца сохраняют поведение.

### 3. Доказать прерывание внутри границы транзакции

- **Цель** — разрешить повтор только при подтверждённом отсутствии исполнителя и результата. Проверку действующего владения из `src/core/chat-queue/service.ts` провести при сверке и в транзакции каждого изменения до фиксации квитанции. Потеря владения должна откатывать всю операцию. Проверка времени ожидания для этого недостаточна.
- **Модули и файлы** — `src/storage/queue-store.ts`, `src/storage/token-budget-store.ts`, `src/storage/lifecycle-store.ts`, `src/core/authorization/service.ts`, `src/app/owner-commands.ts`, `src/app/cabinet-budget.ts` и `src/app/cabinet-settings.ts`. Использовать существующие точки подтверждения изменения. Проверять фактический результат в БД и активность исполнителя как одну согласованную проверку. Не менять схему БД.
- **Тесты** — прервать `set_budget` с пределом 77 до изменения, внутри транзакции и после фиксации до ответа. Закрыть и открыть БД и сокет. Проверить `interrupted` только в первых двух случаях при действующем владении. Для долгой операции ожидать `working`, для неизвестного владения — недоступность, для зафиксированного успеха — `done`. Повторить для включения, выключения, режима и продолжения, включая ревизию. Отдельно проверить восстановление из копии, устаревшие запросы не оживают.
- **Команда проверки** — `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 tests/cabinet-command-recovery.test.ts tests/cabinet-management.test.ts tests/storage-token-budget.test.ts tests/storage-database-restore.test.ts tests/application-chat-control.test.ts tests/application-paused-chats.test.ts tests/queue-lease.test.ts`.
- **Готово**, когда сборка и тесты прошли, сохранённые отказы не превращаются в успех и подтверждённый повтор меняет только выбранный предел. Расход, инициатива и соседний чат сохраняются.

### 4. Восстановить команду в карточке владельца

- **Цель** — сохранить возможность сверки после смены состава карточки. Для `interrupted` и `absent` дать явный повтор сохранённого запроса. Каждая новая неопределённость снимает разрешение повтора.
- **Модули и файлы** — `web/src/chats/settings/useChatCommand.ts`, `web/src/chats/ChatDetails.tsx`, `web/src/chats/settings/ChatBudget.tsx`, `web/src/chats/settings/ChatSettings.tsx` и `web/src/chats/settings/ChatReconnection.tsx`. Сверку привязать к подключению и виду команды, чтобы она пережила переход из паузы в активный режим. При смене поколения не переносить разрешение.
- **Тесты** — в `web/tests/chat-command.test.tsx` восстановить сохранённый запрос с прежним ключом, значением 77, полем и поколением. Проверить 45 секунд без автоматической записи, медленное чтение, паузу 4,5 секунды после ответа, потерю связи после разрешения повтора, двойное нажатие, одно подтверждение по `done` и отмену опроса. В `web/tests/cabinet.test.tsx` проверить оба входа, продолжение группы и смену карточки.
- **Команда проверки** — `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 web/tests/chat-command.test.tsx web/tests/cabinet.test.tsx tests/cabinet-management.test.ts tests/application-token-budget.test.ts`.
- **Готово**, когда сборка и тесты прошли, владелец может повторить исходное действие только явным нажатием, а после завершения видит актуальное состояние.

### 5. Пройти отказ, перезапуск и смену версии через API

- **Цель** — проверить весь путь от обеих сессий через Unix-сокет до квитанции бота и обратно.
- **Модули и файлы** — `tests/cabinet-command-recovery.test.ts`, `tests/helpers/web-cabinet.ts`, `tests/web-server.test.ts`, `tests/cabinet-version-compatibility.test.ts`, `backend/src/server.ts`, `backend/src/cabinet-bot.ts`. Сверить [независимость сервисов](../../audit/prompts/container-isolation-audit-prompt.md#L144) на изолированном стенде.
- **Тесты** — сравнить обрыв до отправки и после неё. Остановить слушатель и вернуть его, проверить сохранение выхода, чтение статуса без повторной записи, недоступность команд локальным ролям и старому поколению. Задержать ответ до выхода. При старом боте сохранить ожидание, при старом сервере и неизвестном исходе запретить повтор. При откате версии не запускать две копии исполнителя. Сверить единственный приём Gateway и одно расписание копирования, без обращения к рабочей ВМ.
- **Команда проверки** — `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 tests/cabinet-command-recovery.test.ts tests/cabinet-version-compatibility.test.ts tests/cabinet-live.test.ts tests/cabinet-readiness.test.ts tests/web-server.test.ts tests/web-mini-app.test.ts tests/bot-service-restart.test.ts`.
- **Готово**, когда сборка и тесты прошли, повтор не выдаёт полномочий и не меняет вторую беседу, возврат связи и откат не создают вторую запись.

### 6. Ревью и актуализация спецификаций

- **Цель** — сопоставить все критерии с результатами проверок и провести [review](../../../.agents/skills/review/SKILL.md). Зафиксировать выводы по коду, тестам и границам доступа в `docs/reviews/`. Исправить замечания, повторить затронутые проверки и ревью.
- **Модули и файлы** — код и тесты предыдущих шагов. После успешного ревью по [sync-specs](../../../.agents/skills/sync-specs/SKILL.md) уточнить `docs/specs/commands-and-limits.md` и `docs/specs/storage.md` для прерванной команды, владения и квитанций. Сверить `docs/specs/security.md` и `docs/specs/architecture.md` с ограничениями протокола. Обновить `docs/roadmap.md`, `docs/decisions.md` и ссылки в `docs/reviews/README.md`.
- **Итоговая проверка** — сопоставить количество записей и результаты после остановки до и после фиксации. Для каждого вида команд проверить завершение на сайте и в Mini Apps. `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 tests/cabinet-version-compatibility.test.ts tests/cabinet-readiness.test.ts web/tests/chat-command.test.tsx tests/cabinet-command-recovery.test.ts tests/queue-lease.test.ts tests/owner-command-requests.test.ts tests/owner-command-parity.test.ts tests/cabinet-management.test.ts tests/storage-token-budget.test.ts tests/storage-database-restore.test.ts tests/application-chat-control.test.ts tests/application-paused-chats.test.ts web/tests/cabinet.test.tsx tests/application-token-budget.test.ts tests/cabinet-live.test.ts tests/web-server.test.ts tests/web-mini-app.test.ts tests/bot-service-restart.test.ts`. Если правка затронет общий механизм владения очередью за пределами кабинета, дополнительно выполнить `npm test` из-за влияния на остальных исполнителей по [правилам проверки](../../project.md#проверка-и-документация).
- **Завершение** — в задаче и обоих планах указать статус «выполнено» и фактическую дату завершения. По [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач) перенести документы в `docs/tasks/completed/218-cabinet-interrupted-command.md`, `docs/plans/completed/218-cabinet-interrupted-command.md` и `docs/impl-plans/completed/218-cabinet-interrupted-command.md`. Пересчитать относительные пути в документах, обновить входящие ссылки, включая соседние планы, проверить цели и заголовки.
- **Готово**, когда сборка и тесты прошли, критерии подтверждены, у ревью нет открытых замечаний, спецификации согласованы, расхождения разрешены с владельцем, статусы, даты и ссылки проверены.
