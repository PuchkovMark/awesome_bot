# Охват ревью Пенька 20 декабря 2026 года

[Результаты и контрольные примеры](../../191-209-penek-code.md) · [Приёмка](../../191-209-acceptance.md) · [Реестр исходников](modules.csv) · [Реестр задач](tasks.csv)

## Методика

Репозиторий `955eeaaa`, сравнение с `92cfeb9a` на момент проверки. Выполнены `git diff --stat @{upstream}..HEAD` и выборочная сверка с `git show`. В диапазоне 105 файлов. Из них 35 под `src`, 25 под `tests`, 28 в документации. Остальные относятся к кабинету и его стенду.

Для всех отслеживаемых `git ls-files src` файлов TypeScript построено синтаксическое дерево через `typescript.createSourceFile`. Подсчитаны строки, импорты, пути к переэкспортам и динамическим импортам со строковым литералом. Граф содержит 3 735 ссылок, включая внешние модули. Обход от `app/cli.ts`, `app/bot-supervisor.ts` и `app/backup-worker.ts` даёт 620 файлов, от `gateway/cli.ts` — 55. В перечни могут входить общие файлы. При обходе исключены явно типовые импорты. Это приближение статической достижимости. Динамическая загрузка, обращения через процесс и фактическое исполнение кода по нему не определяются. Все исходники, в том числе не достигнутые из этих входов, включены в [CSV](modules.csv).

| Каталог внутри `src` | Файлов TS | Строк | Объявлений импорта | Изменено файлов |
| --- | ---: | ---: | ---: | ---: |
| [app](../../../../src/app/) | 101 | 22852 | 1010 | 6 |
| [channels](../../../../src/channels/) | 29 | 7787 | 188 | 2 |
| [config](../../../../src/config/) | 5 | 532 | 22 | 0 |
| [contracts](../../../../src/contracts/) | 40 | 2378 | 55 | 2 |
| [core](../../../../src/core/) | 133 | 21018 | 574 | 12 |
| [documents](../../../../src/documents/) | 9 | 1115 | 23 | 0 |
| [embeddings](../../../../src/embeddings/) | 2 | 172 | 4 | 0 |
| [evals](../../../../src/evals/) | 38 | 10353 | 259 | 1 |
| [gateway](../../../../src/gateway/) | 18 | 3958 | 139 | 0 |
| [http](../../../../src/http/) | 2 | 52 | 3 | 0 |
| [images](../../../../src/images/) | 1 | 132 | 2 | 0 |
| [llm](../../../../src/llm/) | 10 | 1070 | 30 | 0 |
| [logger](../../../../src/logger/) | 3 | 495 | 14 | 2 |
| [speech](../../../../src/speech/) | 2 | 425 | 4 | 0 |
| [storage](../../../../src/storage/) | 270 | 34238 | 1120 | 8 |
| [tools](../../../../src/tools/) | 29 | 4232 | 95 | 2 |
| [weather](../../../../src/weather/) | 5 | 349 | 10 | 0 |
| [web-search](../../../../src/web-search/) | 21 | 3173 | 80 | 0 |
| **Всего** | **718** | **114 331** | **3 632** | **35** |

В графе две группы с циклическими зависимостями. Проверены также ссылки в собранных модулях. У хранилища замкнута цепочка `chats → lifecycle-store → connection-recovery → chats`. В маршрутизации `choice-actions` взаимно зависит от `chat-polls`, `reply-actions` и `reply-cards`. В проверенных сценариях сбоя инициализации нет. Само наличие циклов не засчитано как функциональная ошибка.

## Проверки за пределами основных модулей

- `node --check` прошёл для шести скриптов [сборки и проверки границ](../../../../scripts/) и пяти файлов [запуска](../../../../ops/stack/runtime/). Разобраны JSON двух токенизаторов и списка городов. Содержимое словарей токенизаторов вручную не оценивалось.
- `gcc -fsyntax-only -Wall -Wextra -Werror -O2` прошёл для шести файлов C в [workers](../../../../workers/). Для `recognize.c` локально не хватало заголовка. Повтор выполнен с заголовками whisper.cpp 1.8.5, архив проверен по SHA-256 из [Dockerfile](../../../../services/penek/Dockerfile#L108). Линковка и транскрибация не выполнялись.
- Через `ast.parse` проверены [конвертер](../../../../workers/document-converter/converter.py) и [процесс SearXNG](../../../../workers/searxng/server.py). У [Reader.java](../../../../workers/document-reader/src/main/java/bot/documents/Reader.java) просмотрены ограничения размера и обработка отказа. В JAR рабочей сборки проверены целостность архива и наличие класса. Повторной сборки Java и независимого запуска всех обработчиков не было.
- `docker ps` показывал четыре здоровых контейнера. Сверены файлы Пенька с манифестом выпуска и отдельно восемь JS-модулей образа с копией исходной сборки. Совпали все восемь. В полной ветке два модуля товарного поиска отличаются от установленных, поэтому для замечания 4 вызваны обе версии. Использованы только программные файлы, без чтения рабочих диалогов или вызовов VK.
- Контрольные опыты с планом, поправками и пересказом выполнены отдельно от штатных наборов. Временные сценарии использовали те же вспомогательные функции из `tests`, подмену ответов и отдельную SQLite. Для поиска использованы захват запроса и вымышленный HTML. Расчёты выполнялись собранным `calculate`. Наблюдения и различия исходных данных записаны при каждом замечании. Ни один из этих опытов не включён в счётчик успешных штатных тестов.

## Повторяемый запуск штатных тестов

Node.js 26.13.1, npm 11.20.0. Запускать из корня проекта. В исходных запусках очищено окружение, кроме пользовательского пути, имени пользователя, домашнего каталога, языка и часового пояса Europe/Moscow. Ключи, флаги внешних прогонов и сокеты приёмки не передавались. Время ожидания теста 90 секунд не меняет внутренние таймеры приложения.

Пройдены **817** тестов в **96** разных файлах из 520 файлов `*.test.ts` под `tests`. Пропущена одна [реальная платная генерация](../../../../tests/openai-image-generation.test.ts#L59). Отдельные наборы прошлой сборки не суммировались с этими результатами.

### Набор 1

46 файлов, пройдено 325, пропущено 0. Длительность 511,03 с.

```sh
npm test -- --maxWorkers=1 --testTimeout=90000 \
  tests/agent-loop-isolation.test.ts \
  tests/agent-loop-security.test.ts \
  tests/application-attachment-understanding.test.ts \
  tests/application-context-compaction.test.ts \
  tests/application-delegation-context.test.ts \
  tests/application-delegation-hy4.test.ts \
  tests/application-delegation-private.test.ts \
  tests/application-history-tools.test.ts \
  tests/application-intent-selection.test.ts \
  tests/application-market-discovery.test.ts \
  tests/application-meme.test.ts \
  tests/application-paused-chats.test.ts \
  tests/application-private-contexts.test.ts \
  tests/application-products.test.ts \
  tests/application-recap-continuation.test.ts \
  tests/application-recap-hy4.test.ts \
  tests/application-recap-recovery.test.ts \
  tests/application-request-quota.test.ts \
  tests/application-search-privacy.test.ts \
  tests/application-weather.test.ts \
  tests/auxiliary-input-meter.unit.test.ts \
  tests/chat-queue-recovery.test.ts \
  tests/chat-queue-request-quota.test.ts \
  tests/context-boundary.test.ts \
  tests/delegation-hy4.test.ts \
  tests/gateway-actions.test.ts \
  tests/gateway-downtime.test.ts \
  tests/gateway-long-task.test.ts \
  tests/gateway-owner-acceptance.test.ts \
  tests/gateway-owner-routing.test.ts \
  tests/gateway-peers.test.ts \
  tests/history-tools.unit.test.ts \
  tests/hy4-input.unit.test.ts \
  tests/market-avito.unit.test.ts \
  tests/market-ozon.unit.test.ts \
  tests/market-searxng.unit.test.ts \
  tests/market-wildberries.unit.test.ts \
  tests/market-yandex.unit.test.ts \
  tests/private-context-deletion.test.ts \
  tests/private-context-restore.test.ts \
  tests/storage-long-task.test.ts \
  tests/storage-private-contexts.test.ts \
  tests/storage-recap-recovery.test.ts \
  tests/storage-recap-requests.test.ts \
  tests/storage-reminders.test.ts \
  tests/tool-registry.test.ts
```

### Набор 2

30 файлов, пройдено 317, пропущено 1. Длительность 164,80 с.

```sh
npm test -- --maxWorkers=1 --testTimeout=90000 \
  tests/router-publication-lifecycle.test.ts \
  tests/lifecycle-cleanup-coverage.test.ts \
  tests/reminder-time.test.ts \
  tests/storage-history-retention.test.ts \
  tests/admin-recovery-service.test.ts \
  tests/storage-database-backup.test.ts \
  tests/storage-chat-polls.test.ts \
  tests/searxng-supervisor.test.ts \
  tests/owner-vk-end-to-end.test.ts \
  tests/vk-owner-consent.test.ts \
  tests/vk-owner-private-data.test.ts \
  tests/vk-budget-membership.test.ts \
  tests/vk-inbound-normalization.test.ts \
  tests/vk-document-upload.test.ts \
  tests/vk-document-delivery.test.ts \
  tests/vk-long-poll.test.ts \
  tests/vk-voice-circles.test.ts \
  tests/vk-introduction.test.ts \
  tests/vk-message-photo.test.ts \
  tests/openai-image-generation.test.ts \
  tests/local-speech.test.ts \
  tests/speech-disclosure.test.ts \
  tests/logger.test.ts \
  tests/llm-contracts.test.ts \
  tests/agent-loop-summary.test.ts \
  tests/application-summary-context.test.ts \
  tests/application-lifecycle.test.ts \
  tests/application-chat-polls.test.ts \
  tests/application-group-reminders.test.ts \
  tests/application-database-backup.test.ts
```

### Набор 3

20 файлов, пройдено 175, пропущено 0. Длительность 316,20 с.

```sh
npm test -- --maxWorkers=1 --testTimeout=90000 \
  tests/calculation.unit.test.ts \
  tests/application-long-task.test.ts \
  tests/application-long-task-delivery.test.ts \
  tests/application-task-choice.test.ts \
  tests/application-task-source.test.ts \
  tests/delegation-correction.test.ts \
  tests/application-delegation-tools.test.ts \
  tests/delegation-result.unit.test.ts \
  tests/delegation-window.test.ts \
  tests/application-delegation-diagnostics.test.ts \
  tests/application-delegation-result.test.ts \
  tests/long-task-cleanup.test.ts \
  tests/long-task-queue.test.ts \
  tests/recap-context.unit.test.ts \
  tests/direct-market-session.test.ts \
  tests/direct-market-flow.test.ts \
  tests/delegation-hy4-document.test.ts \
  tests/storage-history-tools.test.ts \
  tests/history-retention-queue.test.ts \
  tests/storage-delegation-operations.test.ts
```
