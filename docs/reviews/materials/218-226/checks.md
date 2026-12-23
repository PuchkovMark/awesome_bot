# Проверка исправлений кабинета 218–226

21 декабря 2026 года · [Результат ревью](../../218-226-cabinet-fixes.md) · [Исходные опыты](../072-208/checks.md)

## Стенд

Node.js 26.13.1, npm 11.20.0 и Vitest 5.1.1. Отдельная рабочая копия, временные базы SQLite и Unix-сокеты. Сессии браузера и Mini Apps синтетические. Сетевые вызовы VK и моделей заменены подменами. На связанных шагах выполнялись выборочные проверки. Полная сборка и общий запуск объединяют команды девяти планов.

Для [контейнерной проверки](../../../../tests/cabinet-container.test.ts) поверх локального образа `penek-cabinet:release-2e6dbcda` в отдельный каталог помещены свежие `backend/dist` и `web/dist`. Входная команда запускает собранный `cabinet-api/cli.js --serve-site`. Сборка без сети и загрузки образов. В `CABINET_ACCEPTANCE_IMAGE` передан идентификатор локального тестового образа. Тест использовал отдельные каталоги сессий и сокета, контейнер с файловой системой только для чтения и снятыми дополнительными полномочиями.

## Команды

В чистой копии из индекса до первого запуска сборки для скриптов из `docs/research` понадобилось создать `dist` командой `node scripts/build-esm.mjs`. Без этих модулей ESLint сообщил о девяти неразрешённых импортах. После их сборки штатная проверка прошла с исходными правилами. Для отдельной проверки только подготовленных изменений образ повторно собран из этой копии и выполнен `tests/cabinet-container.test.ts`.

```sh
npm run build
npm test -- --maxWorkers=1 --testTimeout=60000 \
  tests/application-bot-admin-management.test.ts tests/application-chat-control.test.ts \
  tests/application-chat-request-metrics.test.ts tests/application-command-help.test.ts \
  tests/application-participant-changes.test.ts tests/application-paused-chats.test.ts \
  tests/application-token-budget.test.ts tests/backup-schedule.test.ts \
  tests/bot-backup-supervisor.test.ts tests/bot-service-restart.test.ts \
  tests/cabinet-bot.test.ts tests/cabinet-chat-titles.test.ts \
  tests/cabinet-command-recovery.test.ts tests/cabinet-container.test.ts \
  tests/cabinet-live.test.ts tests/cabinet-management.test.ts \
  tests/cabinet-participants.test.ts tests/cabinet-readiness.test.ts \
  tests/cabinet-report-attribution.test.ts tests/cabinet-version-compatibility.test.ts \
  tests/chat-request-metrics-report.test.ts tests/gateway-inbound.test.ts \
  tests/gateway-migration.test.ts tests/lifecycle-paused-chats.test.ts \
  tests/owner-command-parity.test.ts tests/owner-command-requests.test.ts \
  tests/participant-movements.test.ts tests/queue-lease.test.ts \
  tests/storage-chat-request-metrics.test.ts tests/storage-database-restore.test.ts \
  tests/storage-token-budget.test.ts tests/vk-long-poll.test.ts \
  tests/web-mini-app.test.ts tests/web-server.test.ts \
  tests/web-session-store.test.ts tests/web-site.test.ts \
  tests/web-vk-id.test.ts web/tests/cabinet-activity.test.tsx \
  web/tests/cabinet-error-page.test.tsx web/tests/cabinet-stale-values.test.tsx \
  web/tests/cabinet-token-report.test.tsx web/tests/cabinet.test.tsx \
  web/tests/chat-command.test.tsx web/tests/chat-participants.test.tsx \
  web/tests/chat-reset-storage.test.tsx web/tests/chat-reset.test.tsx \
  web/tests/live-value.test.tsx
```

Сборка прошла, включая ESLint, проверки каталогов, контекста и трассировок, Prettier, TypeScript, сборку бота, сервера и сайта. В общем прогоне 47 файлов, 268 успешных тестов, пропущенных нет. Повторный прогон на отдельной копии изменений `22618eeb` дал тот же результат. Полный набор всех тестов репозитория не запускался. Общая очередь, схема хранения и конфигурация тестов не менялись.

## Страница ошибки

В Chrome без графического интерфейса открыт собранный сайт с локальным API. Для узкого экрана использован маршрут Mini Apps в тестовом фрейме. Успешный ответ на запрос списка содержал `todayMessages: null`. Проверены активный элемент, текст страницы и ширина документа. Во всех четырёх случаях фокус на заголовке «Произошла ошибка», видны «Повторить» и «Выйти», нет скрытого названия группы, параметров запуска и горизонтальной прокрутки.

| Ширина | Светлая тема | Тёмная тема |
| --- | --- | --- |
| 375 пикселей | [Снимок](375-light.png) | [Снимок](375-dark.png) |
| 1280 пикселей | [Снимок](1280-light.png) | [Снимок](1280-dark.png) |

Действия кнопок и переход к корректному списку проверены [сценариями React](../../../../web/tests/cabinet-error-page.test.tsx). Установка на рабочую ВМ и обращения к настоящему VK не выполнялись.
