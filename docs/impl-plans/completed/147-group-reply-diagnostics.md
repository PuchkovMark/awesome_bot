# План реализации 147 — Почему Пенёк промолчал или потерял найденный ответ

- Номер: 147
- Название: Почему Пенёк промолчал или потерял найденный ответ
- Статус: выполнено
- Дата: 2026-12-13
- Утверждение: 2026-12-13 [владелец подтвердил все планы реализации 140–157](../../decisions.md#2026-12-13--утверждение-планов-реализации-с-140-по-157).
- Дата завершения: 2026-12-14
- Связанные документы: [Задача 147](../../tasks/completed/147-group-reply-diagnostics.md#критерии-приёмки) · [Утверждённый план фичи](../../plans/completed/147-group-reply-diagnostics.md) · [Подтверждение владельца](../../decisions.md#2026-12-13--утверждение-планов-фич-с-140-по-157) · [Трассировка](../../specs/agent-loop.md#трассировка-ответа) · [Доступ](../../specs/security.md#доступ-к-трассировкам-f26) · [Хранение](../../specs/storage.md#хранение-трассировок-f26)

## Упорядоченные шаги

Для каждого различаемого исхода взять контрольный случай из [таблицы аудита](../../audit/reports/penek-audit-2026-12-13.md#минимальные-дополнения). Личный мост OpenClaw из этого контура исключён. Ориентиры размера — до 4 КиБ на новые детали внутри действующего предела. Фактическая конфигурация имеет приоритет.

Пути даны от корня проекта. Каждый шаг оставляет рабочую сборку и оформляется отдельным коммитом. В автоматических тестах внешние сервисы, VK и модель подменяются. Порядок проверок — по [правилам проекта](../../project.md#проверка-и-документация).

### 1. Добавить совместимое описание диагностических данных

- Цель: Ввести ограниченные поля для этапов, номеров шагов и родительских вызовов, счётчиков, причин завершения и состояния доставки. Проверять допустимые значения до сериализации. Сохранить чтение старых трасс, неизвестные значения и урезанный исход при превышении лимита. Критерии 4, 5.
- Модули и файлы: `src/storage/trace-types.ts`, `src/storage/trace-validation.ts`, `src/storage/trace-store.ts`, `src/core/response-tracing/config.ts`.
- Тесты: Проверить старую форму, точный лимит, длинный список вызовов и случайные поля. Подмешать контрольные строки из аргумента, результата, имени автора и секрета, убедиться в отсутствии их в записи и диагностике. Запустить `npm test -- tests/storage-traces.test.ts tests/storage-traces-migration.test.ts tests/response-tracing-config.test.ts tests/response-tracing-boundary.test.ts`. Выполнить `npm run check:traces`.
- Условие готовности: `npm run build` и указанные проверки проходят. Читаются прежние записи. Новые поля принимаются только по перечню. Переполнение сохраняет исход и число пропущенных деталей.

### 2. Отделить решение до очереди от начала задания

- Цель: Завести отдельную краткую причину со ссылкой на уже записанный вход и поколение. Добавить новую миграцию в `src/storage/migrations/` под следующим свободным номером. Срок — минимум из суток, срока трассировки и доступности входа. Спроектировать удаление по источнику и независимый отказ записи без влияния на транзакцию приёма. Критерии 1, 4, 5.
- Модули и файлы: `src/storage/migrations/index.ts`, `src/storage/queue-store.ts`, `src/storage/group-reply-gate-store.ts`, `src/core/message-router/service.ts`, `src/storage/routing-diagnostics.ts` (новый файл).
- Тесты: На одном входе различить отсутствие обращения, молчание оценщика, перегрузку и начало работы. Проверить ноль новых заданий при пропуске, отсутствие записи при выключении, сбой диагностики, очистку и истечение срока. Запустить `npm test -- tests/storage-migrations.test.ts tests/router-admission.test.ts tests/response-tracing-queue.test.ts tests/response-tracing-cleanup.test.ts tests/storage-personal-data.test.ts`. Из-за миграции общей БД дополнительно выполнить `npm test`.
- Условие готовности: `npm run build` и указанные проверки проходят. Решение можно объяснить после перезапуска. Выбор маршрута, расход и число заданий совпадают с контрольными.

### 3. Связать операции и сохранённые факты с попыткой

- Цель: Отметить интервалы оценки, ожидания и модели. Снять набор разрешённых, показанных, открытых и вызванных операций по версии каталога. Связать вложенные чтения с родителем, число найденных и показанных записей — с доказуемыми ссылками в следующем запросе и причиной сокращения. Свободный пересказ без доказуемых ссылок считать неизвестным. Критерии 1–4.
- Модули и файлы: `src/core/chat-queue/service.ts`, `src/core/agent-loop/service.ts`, `src/app/model-tools.ts`, `src/tools/history.ts`, `src/tools/history-hybrid.ts`, `src/core/message-router/publication-service.ts`.
- Тесты: новый файл `tests/application-trace-evidence.test.ts`. Сравнить пустой поиск, возврат числа вместо сообщений, потерю при упаковке и повторный пустой вызов. Проверить различие ошибки действия, доставленного ответа, отказа и неизвестной квитанции. Запустить `npm test -- tests/application-trace-evidence.test.ts tests/application-code-mode.test.ts tests/response-tracing-context.test.ts tests/response-tracing-publication.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. По метаданным виден первый этап потери факта. Вложенные чтения не засчитываются как независимые шаги модели.

### 4. Ограничить чтение и измерить стоимость

- Цель: Дать владельцу доступ только к выбранному чату и поколению с повторной проверкой полномочий. Не расширять видимость для остальных ролей и не публиковать детали в беседу. Сверить время и объём записи по одинаковому потоку входов с диагностикой и без неё. Критерии 4, 5.
- Модули и файлы: `src/core/response-tracing/diagnostics.ts`, `src/storage/trace-store.ts`, `src/storage/routing-diagnostics.ts`, `src/core/response-tracing/metrics.ts`.
- Тесты: Проверить владельца, отзыв роли, другую область, старое поколение, сбой записи и граничный объём. Нагрузочная серия нужна для оценки стоимости записи пропусков на фоне обычных ответов. Запустить `npm test -- tests/response-tracing-access.test.ts tests/response-tracing-explanation.test.ts tests/response-tracing-cleanup.test.ts` и `npm run test:queue-load -- tests/load/response-tracing-load.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Диагностика соблюдает область доступа и фактические пределы, влияние на задержку измерено, пользовательский исход сохранён.

### 5. Ревью и актуализация спецификаций

- Цель: сверить критерии 1–5 с результатами шагов через `review`. Устранить замечания, повторить проверки и ревью. После успешного ревью выполнить `sync-specs`. Необъяснённые расхождения вынести на решение владельца.
- Модули и файлы: проверить все изменения предыдущих шагов. Согласовать `docs/specs/agent-loop.md`, `docs/specs/storage.md`, `docs/specs/security.md`, `docs/specs/privacy.md` и описание доступа в `README.md`. Обновить `docs/roadmap.md` и `docs/decisions.md`. Конечные пути документов — `docs/tasks/completed/147-group-reply-diagnostics.md`, `docs/plans/completed/147-group-reply-diagnostics.md`, `docs/impl-plans/completed/147-group-reply-diagnostics.md`.
- Тесты: на итоговой версии подтвердить `npm run build` и `npm test -- tests/storage-traces.test.ts tests/storage-traces-migration.test.ts tests/response-tracing-config.test.ts tests/response-tracing-boundary.test.ts tests/storage-migrations.test.ts tests/router-admission.test.ts tests/response-tracing-queue.test.ts tests/response-tracing-cleanup.test.ts tests/storage-personal-data.test.ts tests/application-trace-evidence.test.ts tests/application-code-mode.test.ts tests/response-tracing-context.test.ts tests/response-tracing-publication.test.ts tests/response-tracing-access.test.ts tests/response-tracing-explanation.test.ts` и `npm run test:queue-load -- tests/load/response-tracing-load.test.ts`. Подтвердить полный `npm test` на итоговой схеме и результаты нагрузки по трассировке. После переноса проверить относительные ссылки в трёх документах и все входящие ссылки по репозиторию, включая якоря.
- Условие готовности: сборка и тесты проходят, замечаний не осталось. Различимы все групповые случаи из критериев без хранения содержимого. Удаление и доступ проверены. Спецификации согласованы. У задачи и обоих планов стоят статус «выполнено» и дата завершения. Все три документа перенесены по [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач), ссылки исправлены и проверены.

## Результаты проверки

Причины до очереди доступны владельцу до 24 часов. Трасса различает выдачу операций, вложенные вызовы и известные счётчики. [Результаты](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/143-154-penek-results.md) · [Архив](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/materials/penek-143-157-2026-12-14.zip)

Шаги завершены, ревью после исправлений пройдено. Проверены сборка и предусмотренные для задачи сценарии. Состав серий, отдельные проверки со стендами и ограничения перечислены в [сводке проверок](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/143-154-penek-results.md#проверки-всей-серии).
