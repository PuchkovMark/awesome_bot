# План реализации 148 — Понятная структура экранов и компонентов в web/src

- Номер: 148
- Название: Понятная структура экранов и компонентов в web/src
- Статус: выполнено
- Дата: 2026-12-13
- Утверждение: 2026-12-13 [владелец подтвердил все планы реализации 140–157](../../decisions.md#2026-12-13--утверждение-планов-реализации-с-140-по-157).
- Дата завершения: 2026-12-14
- Связанные документы: [Задача 148](../../tasks/completed/148-cabinet-frontend-structure.md#критерии-приёмки) · [Утверждённый план фичи](../../plans/completed/148-cabinet-frontend-structure.md) · [Подтверждение владельца](../../decisions.md#2026-12-13--утверждение-планов-фич-с-140-по-157) · [Слои](../../specs/architecture.md#стек-и-слои) · [Кабинет](../../specs/architecture.md#личный-кабинет-владельца-в-docker) · [Беседы](../../specs/commands-and-limits.md#беседы-в-личном-кабинете) · [Доступ](../../specs/security.md#доступ-к-веб-кабинету)

## Упорядоченные шаги

Ориентир — [дерево клиента](../../audit/reports/penek-code-quality-2026-12-13.md#пример-дерева-для-обсуждения). Имена в целевых каталогах обозначают новые пути существующих модулей, новые самостоятельные части отмечены отдельно. В каждом переносе одновременно обновлять все импорты, включая тестовые и динамические. Сервер `src/web` и публичные контракты не перемещать.

Пути даны от корня проекта. Каждый шаг оставляет рабочую сборку и оформляется отдельным коммитом. В автоматических тестах внешние сервисы, VK и модель подменяются. Порядок проверок — по [правилам проекта](../../project.md#проверка-и-документация).

### 1. Разделить оболочку, платформу и общие модули

- Цель: Оставить в корне точки входа, стили и ресурсы. Перенести оболочку в `app/`, подключение в `vk/`, клиент API и локальные маршруты в `shared/`. Разместить тему и общие элементы в `shared/theme/` и `shared/ui/`. Отделить представление статуса от подписки и чтения с одним общим контекстом. Критерии 1, 3–5.
- Модули и файлы: `web/index.html`, `web/src/boot.ts`, `web/src/main.tsx`, `web/src/Cabinet.tsx`, `web/src/api.ts`, `web/src/local-route.ts`, `web/src/hosted-mini.ts`, `web/src/ConnectionPanel.tsx`, `web/src/cabinet-live.tsx`, `web/src/shared/live/useCabinetWatch.ts` (новый файл), `web/src/shared/live/useLiveRead.ts` (новый файл), `web/src/shared/live/LiveChanges.ts` (новый файл), `web/src/shared/live/LiveStatus.tsx` (новый файл).
- Тесты: Проверить загрузку обоих входов, восстановление страницы, выход, переключение темы, состояние связи и отказ панели. Сравнить отложенный импорт панели подключения до и после. Запустить `npm test -- web/tests/cabinet.test.tsx web/tests/live-value.test.tsx tests/web-mini-app.test.ts tests/web-site.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Обе среды запускают кабинет. Общие модули не импортируют экраны. Повторная отрисовка не размножает наблюдателей.

### 2. Развести навигацию по беседам и настройки

- Цель: Выделить `LocalChats` из `ChatParticipants`. Перенести общий список и детали в `chats/`, настройки, бюджет и переподключение в `chats/settings/`. Вынести общий хук команд, исключив зависимость бюджета и переподключения от компонента настроек. Критерии 1, 2, 4.
- Модули и файлы: `web/src/ChatParticipants.tsx`, `web/src/ChatList.tsx`, `web/src/ChatDetails.tsx`, `web/src/ChatSettings.tsx`, `web/src/ChatBudget.tsx`, `web/src/ChatReconnection.tsx`, `web/src/chats/LocalChats.tsx` (новый файл), `web/src/chats/settings/useChatCommand.ts` (новый файл).
- Тесты: Проверить общий и локальный вход, возврат назад, прямую ссылку, отказ роли, смену поколения и одинаковое исполнение общей команды с восстановлением статуса. Запустить `npm test -- web/tests/cabinet.test.tsx web/tests/chat-participants.test.tsx tests/cabinet-management.test.ts tests/cabinet-participants.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Навигация принадлежит экранам бесед. Уровень доступа, формат ссылки и единственность команды не изменились.

### 3. Сгруппировать отчёты и их локальное состояние

- Цель: Перенести отчёты и выбор периода в `reports/`. Разделить `participants/`, `activity/` и `tokens/`. Локальный запрос участников оставить рядом с отчётом, общий график истории активности и токенов — в `reports/`. Сохранить динамическую загрузку таблицы участников и графика истории сообщений. Критерии 1–5.
- Модули и файлы: `web/src/ChatReports.tsx`, `web/src/ChatParticipants.tsx`, `web/src/ReportControls.tsx`, `web/src/MemberActivityTable.tsx`, `web/src/MemberMovementChart.tsx`, `web/src/MessageHistoryChart.tsx`, `web/src/reports/participants/useReport.ts` (новый файл), `web/src/reports/activity/ActivityTable.tsx` (новый файл), `web/src/reports/tokens/TokenTable.tsx` (новый файл), `web/src/reports/tokens/SplitTokens.tsx` (новый файл), `web/src/reports/HistoryChart.tsx` (новый файл).
- Тесты: Проверить независимые периоды, сортировку, раскрытые строки, возврат со страницы, обновление показателя и отзыв доступа. Проверить собранные файлы и запросы в браузере и Mini Apps на тестовых данных. Запустить `npm test -- web/tests/chat-participants.test.tsx web/tests/cabinet.test.tsx web/tests/live-value.test.tsx tests/cabinet-live.test.ts tests/cabinet-report-attribution.test.ts`. Проверить `npm run typecheck` и `npm run web:build`, включая импорты Vite и шрифты.
- Условие готовности: `npm run build` и указанные проверки проходят. По дереву находятся все экраны и отчёты, корень не содержит набора виджетов. Отложенные части загружаются по требованию, нет дублирования API и зависимостей от сервера.

### 4. Ревью и актуализация спецификаций

- Цель: сверить критерии 1–5 с результатами шагов через `review`. Устранить замечания, повторить проверки и ревью. После успешного ревью выполнить `sync-specs`. Необъяснённые расхождения вынести на решение владельца.
- Модули и файлы: проверить все изменения предыдущих шагов. Отразить структуру клиента в `docs/code-style.md` и сверить неизменность `docs/specs/architecture.md`, `docs/specs/security.md`, `docs/specs/commands-and-limits.md` и `docs/chat-role-analytics.md`. Обновить ссылки на перенесённые исходники в `docs/audit/reports/penek-code-quality-2026-12-13.md`, сохранив дату исходного среза. Обновить `docs/roadmap.md` и `docs/decisions.md`. Конечные пути документов — `docs/tasks/completed/148-cabinet-frontend-structure.md`, `docs/plans/completed/148-cabinet-frontend-structure.md`, `docs/impl-plans/completed/148-cabinet-frontend-structure.md`.
- Тесты: на итоговой версии подтвердить `npm run build` и `npm test -- web/tests/cabinet.test.tsx web/tests/live-value.test.tsx tests/web-mini-app.test.ts tests/web-site.test.ts web/tests/chat-participants.test.tsx tests/cabinet-management.test.ts tests/cabinet-participants.test.ts tests/cabinet-live.test.ts tests/cabinet-report-attribution.test.ts`. После переноса проверить относительные ссылки в трёх документах и все входящие ссылки по репозиторию, включая якоря.
- Условие готовности: сборка и тесты проходят, замечаний не осталось. Все экранные сценарии и границы прав сохранены. Не осталось импортов из старого расположения. Спецификации согласованы. У задачи и обоих планов стоят статус «выполнено» и дата завершения. Все три документа перенесены по [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач), ссылки исправлены и проверены.

## Результаты проверки

Экраны кабинета разделены по назначению. В корне web/src осталась одна точка входа TSX. Проверены браузер и имитация Mini Apps. [Результаты](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/143-154-penek-results.md) · [Архив](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/materials/penek-143-157-2026-12-14.zip)

Шаги завершены, ревью после исправлений пройдено. Проверены сборка и предусмотренные для задачи сценарии. Состав серий, отдельные проверки со стендами и ограничения перечислены в [сводке проверок](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/143-154-penek-results.md#проверки-всей-серии).
