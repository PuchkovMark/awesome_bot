# План реализации 150 — Проверка async/await и обработки ошибок Promise

- Номер: 150
- Название: Проверка async/await и обработки ошибок Promise
- Статус: выполнено
- Дата: 2026-12-13
- Утверждение: 2026-12-13 [владелец подтвердил все планы реализации 140–157](../../decisions.md#2026-12-13--утверждение-планов-реализации-с-140-по-157).
- Дата завершения: 2026-12-14
- Связанные документы: [Задача 150](../../tasks/completed/150-eslint-async-promises.md#критерии-приёмки) · [Утверждённый план фичи](../../plans/completed/150-eslint-async-promises.md) · [Подтверждение владельца](../../decisions.md#2026-12-13--утверждение-планов-фич-с-140-по-157) · [Проверка актуальности и стиль](../../code-style.md) · [Правила проверки](../../project.md#проверка-и-документация) · [Жизненный цикл](../../specs/architecture.md#жизненный-цикл-приложения)

## Упорядоченные шаги

Использовать [отчёт с расположением срабатываний](../../audit/reports/penek-eslint-2026-12-13.csv) как исходный список. После переезда кабинета сопоставлять места по назначению функций. Каждая включаемая обязательная проверка должна проходить на всём своём охвате в том же шаге.

Пути даны от корня проекта. Каждый шаг оставляет рабочую сборку и оформляется отдельным коммитом. В автоматических тестах внешние сервисы, VK и модель подменяются. Порядок проверок — по [правилам проекта](../../project.md#проверка-и-документация).

### 1. Включить проверку типов на реальных проектах

- Цель: Проверить привязку TypeScript к корневому и клиентскому проектам. Подключить `await-thenable`, `return-await` для защищённых участков и контроль исполнителя Promise. Проверить две найденные границы возврата внутри `try` и фактическую обработку отказов. Проверки базового ESLint не дублировать. Критерии 1, 2, 5.
- Модули и файлы: `eslint.config.mjs`, `tsconfig.json`, `web/tsconfig.json`, `src/app/owner-operator.ts`, `src/channels/vk/outbound.ts`, `src/channels/vk/api.ts`, `src/documents/converter.ts`, `src/speech/openai.ts`.
- Тесты: новый файл `tests/eslint-async-types.test.ts`. На проверочных фрагментах воспроизвести неподходящий `await`, отклонение возвращённого Promise, асинхронный исполнитель и неожиданный возврат из него. Убедиться, что обработчик срабатывает ровно в ожидаемом месте. Запустить `npm test -- tests/eslint-async-types.test.ts tests/owner-operator.test.ts tests/vk-outbound-publication.test.ts tests/vk-api-rate-limit.test.ts`. Выполнить `npm run lint` и `npm run typecheck`.
- Условие готовности: `npm run build` и указанные проверки проходят. Контрольные нарушения дают ошибки нужных правил. Поддерживаемые файлы разобраны без ошибок поиска проекта.

### 2. Закрыть пропуски в обработчиках событий

- Цель: Подключить `no-misused-promises`. Сохранить идентичность функции подписки и отписки, явный путь ошибки асинхронной работы и повторное использование обработчика двух кнопок. Обойти остальные места из CSV с тем же критерием. Критерии 1, 3, 5.
- Модули и файлы: `eslint.config.mjs`, `src/app/bot-service.ts`, `src/app/bot-supervisor.ts`, `src/app/cabinet-bot.ts`, `src/app/private-bridge.ts`, `src/web/server.ts`, `src/embeddings/worker.ts`, `web/src/Cabinet.tsx`.
- Тесты: Добавить асинхронный предикат и потерянное отклонение в обработчике. Подменить отказ входа и выхода, повторное нажатие, сбой обработчика процесса и снятие подписки. При выполненной 148 использовать `web/src/app/Cabinet.tsx`. Запустить `npm test -- tests/eslint-async-types.test.ts tests/bot-service-reads.test.ts tests/bot-service-restart.test.ts tests/web-server.test.ts tests/vk-private-bridge.test.ts web/tests/cabinet.test.tsx`.
- Условие готовности: `npm run build` и указанные проверки проходят. Отказ учтён один раз. Кнопки возвращаются в рабочее состояние, лишних подписок и необработанных отказов нет.

### 3. Сделать наблюдаемыми фоновые операции

- Цель: Проверить 31 место производственного кода и соответствующие тесты для `no-floating-promises` с `ignoreVoid: false`. Для каждого случая определить ожидание, передачу результата или наблюдаемую фоновую работу. Оценить самостоятельную пользу `eslint-plugin-promise` на цепочках и сохранить только полезные проверки без дублей. Критерии 1, 3–5.
- Модули и файлы: `eslint.config.mjs`, `package.json`, `package-lock.json`, `src/app/service.ts`, `src/app/control-publications.ts`, `src/llm/client.ts`, `src/documents/worker-service.ts`, `web/src/boot.ts`, `web/src/cabinet-live.tsx`.
- Тесты: Контроль включает `void` без перехвата, уже защищённую работу, ошибку в `then`, отмену, завершение приложения, последовательные попытки и их порядок. При выполненной 148 проверить соответствующие части `web/src/shared/live/`. Запустить `npm test -- tests/eslint-async-types.test.ts tests/chat-queue-order.test.ts tests/chat-queue-stop.test.ts tests/agent-loop-retries.test.ts tests/llm-client.test.ts web/tests/cabinet.test.tsx web/tests/live-value.test.tsx`. Выполнить `npm run lint`, `npm run format:check` и полный `npm test` из-за изменений обработчиков в разных подсистемах.
- Условие готовности: `npm run build` и указанные проверки проходят. Ошибочный фрагмент останавливает lint. Все исходные сообщения разобраны без массового распараллеливания и изменения политики повторов.

### 4. Ревью и актуализация спецификаций

- Цель: сверить критерии 1–5 с результатами шагов через `review`. Устранить замечания, повторить проверки и ревью. После успешного ревью выполнить `sync-specs`. Необъяснённые расхождения вынести на решение владельца.
- Модули и файлы: проверить все изменения предыдущих шагов. Описать соглашения в `docs/code-style.md`, проверить `docs/project.md` и сохранение жизненного цикла в `docs/specs/architecture.md`. Обновить `docs/roadmap.md` и `docs/decisions.md`. Конечные пути документов — `docs/tasks/completed/150-eslint-async-promises.md`, `docs/plans/completed/150-eslint-async-promises.md`, `docs/impl-plans/completed/150-eslint-async-promises.md`.
- Тесты: на итоговой версии подтвердить `npm run build` и `npm test -- tests/eslint-async-types.test.ts tests/owner-operator.test.ts tests/vk-outbound-publication.test.ts tests/vk-api-rate-limit.test.ts tests/bot-service-reads.test.ts tests/bot-service-restart.test.ts tests/web-server.test.ts tests/vk-private-bridge.test.ts web/tests/cabinet.test.tsx tests/chat-queue-order.test.ts tests/chat-queue-stop.test.ts tests/agent-loop-retries.test.ts tests/llm-client.test.ts web/tests/live-value.test.tsx`. Проверить полный `npm test` для всех изменённых границ асинхронной работы. После переноса проверить относительные ссылки в трёх документах и все входящие ссылки по репозиторию, включая якоря.
- Условие готовности: сборка и тесты проходят, замечаний не осталось. Определена ответственность за каждый фоновый запуск, сохранено прежнее внешнее поведение. Спецификации согласованы. У задачи и обоих планов стоят статус «выполнено» и дата завершения. Все три документа перенесены по [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач), ссылки исправлены и проверены.

## Результаты проверки

Обязательны проверки Promise по типам обоих проектов. Для 124 исходных сообщений зафиксированы решения, включая 15 параметров из задачи 149. [Результаты](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/151-eslint-rules.md) · [Разбор сигналов](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/materials/150-eslint-disposition.csv) · [Архив](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/materials/penek-143-157-2026-12-14.zip)

Шаги завершены, ревью после исправлений пройдено. Проверены сборка и предусмотренные для задачи сценарии. Состав серий, отдельные проверки со стендами и ограничения перечислены в [сводке проверок](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/143-154-penek-results.md#проверки-всей-серии).
