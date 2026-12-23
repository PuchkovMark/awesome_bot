# План реализации 153 — Отдельная проверка последствий квитанции о доставке

- Номер: 153
- Название: Отдельная проверка последствий квитанции о доставке
- Статус: выполнено
- Дата: 2026-12-13
- Утверждение: 2026-12-13 [владелец подтвердил все планы реализации 140–157](../../decisions.md#2026-12-13--утверждение-планов-реализации-с-140-по-157).
- Дата завершения: 2026-12-14
- Связанные документы: [Задача 153](../../tasks/completed/153-publication-receipt-boundary.md#критерии-приёмки) · [Утверждённый план фичи](../../plans/completed/153-publication-receipt-boundary.md) · [Подтверждение владельца](../../decisions.md#2026-12-13--утверждение-планов-фич-с-140-по-157) · [Публикация](../../specs/agent-loop.md#публикация-исхода-и-молчание) · [Изменение темы](../../specs/agent-loop.md#ответ-с-изменением-памяти-темы) · [Состояние темы](../../specs/storage.md#состояние-тем-разговора) · [Слои](../../specs/architecture.md#стек-и-слои)

## Упорядоченные шаги

Рефакторинг сохраняет фактический порядок транзакций. Точка сравнения — действующий `confirmPart` и его вызывающие пути в начале работ. Отделять только вывод о последствиях квитанции. Исполнение изменений и повторная проверка актуальности остаются в координаторе.

Пути даны от корня проекта. Каждый шаг оставляет рабочую сборку и оформляется отдельным коммитом. В автоматических тестах внешние сервисы, VK и модель подменяются. Порядок проверок — по [правилам проекта](../../project.md#проверка-и-документация).

### 1. Описать исходы действующей публикации

- Цель: Зафиксировать порядок подтверждения одиночной и составной доставки для уведомления, инициативы, уточнения, текста и вложения. Сравнить исходный журнал, части, влияние на тему и метрики. Отделить отсутствие квитанции от подтверждённого отказа. Критерии 1, 2.
- Модули и файлы: `src/core/message-router/publication-service.ts`, `src/core/message-router/publication.ts`, `src/storage/conversation-topics.ts`, `src/storage/notice-store.ts`.
- Тесты: Добавить «Лавка и пруд» с доставкой без квитанции, правильную и неверную цель первой части, повтор промежуточной и последней части, несовпадение полного текста. Сравнить состояние до и после. Запустить `npm test -- tests/router-loop-publication.test.ts tests/response-tracing-publication.test.ts tests/application-conversation-topics.test.ts tests/vk-outbound-publication.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Сохранён исходный набор проверок. Разрешение на отправку не засчитано как получение квитанции.

### 2. Вынести расчёт последствий подтверждённой части

- Цель: Определять в ядре по виду публикации, номеру, признаку последней части, предыдущим квитанциям и проверенным входам, допустимы ли фиксация темы, отметка медиа и учёт части. Сохранить различие между локальным повтором `samePart` и долговременным `newlyConfirmed`. Подключить расчёт к существующей транзакции. Критерии 1, 2, 4.
- Модули и файлы: `src/core/message-router/publication-receipt.ts` (новый файл), `src/core/message-router/publication-service.ts`, `src/storage/chat-request-metrics-store.ts`.
- Тесты: новый файл `tests/publication-receipt.unit.test.ts`. В памяти перебрать сочетания таблицы шага 1 и проверить чистоту повторного расчёта. В приложении сравнить подтверждение последней части с частичной отправкой для текста, фото и документа. Запустить `npm test -- tests/publication-receipt.unit.test.ts tests/router-loop-publication.test.ts tests/application-chat-request-metrics.test.ts tests/application-conversation-topics.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Новый модуль не обращается к платформе или БД. Успешный полный ход фиксируется только при совпадающем тексте и актуальных основаниях. Записи выполняются в исходной транзакции.

### 3. Проверить откат и повторное получение квитанции

- Цель: Сверить итог транзакции с локальным набором частей при ошибке между записью сообщения и подтверждением темы. Проверить восстановление прогресса, завершение и позднюю квитанцию. Не перемещать проверку источников и допуска из текущей области. Критерии 2–4.
- Модули и файлы: `src/core/message-router/publication-service.ts`, `src/storage/conversation-topics.ts`, `src/storage/media-activity-store.ts`, `src/storage/web-answer-sources.ts`.
- Тесты: На подмене вызвать ошибку записи, повтор после перезапуска, отмену и потерю квитанции. Проверить следы частичной доставки, отсутствие второго факта, повторного расхода или слепой отправки, сохранение входного факта участника. Запустить `npm test -- tests/router-publication-lifecycle.test.ts tests/router-recovery.test.ts tests/response-tracing-publication.test.ts tests/application-vk-web-photos.test.ts tests/application-vk-documents.test.ts tests/application-conversation-topics.test.ts tests/platform-imports.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Восстановление, откат и трассировка совпадают с исходным поведением. Граница ядра соблюдена.

### 4. Ревью и актуализация спецификаций

- Цель: сверить критерии 1–4 с результатами шагов через `review`. Устранить замечания, повторить проверки и ревью. После успешного ревью выполнить `sync-specs`. Необъяснённые расхождения вынести на решение владельца.
- Модули и файлы: проверить все изменения предыдущих шагов. Проверить соответствие `docs/specs/agent-loop.md`, `docs/specs/storage.md` и `docs/specs/architecture.md`. Новых требований к доставке нет. Обновить `docs/roadmap.md` и `docs/decisions.md`. Конечные пути документов — `docs/tasks/completed/153-publication-receipt-boundary.md`, `docs/plans/completed/153-publication-receipt-boundary.md`, `docs/impl-plans/completed/153-publication-receipt-boundary.md`.
- Тесты: на итоговой версии подтвердить `npm run build` и `npm test -- tests/router-loop-publication.test.ts tests/response-tracing-publication.test.ts tests/application-conversation-topics.test.ts tests/vk-outbound-publication.test.ts tests/publication-receipt.unit.test.ts tests/application-chat-request-metrics.test.ts tests/router-publication-lifecycle.test.ts tests/router-recovery.test.ts tests/application-vk-web-photos.test.ts tests/application-vk-documents.test.ts tests/platform-imports.test.ts`. Выполнить полный `npm test` из-за общего пути подтверждений всех видов публикации. После переноса проверить относительные ссылки в трёх документах и все входящие ссылки по репозиторию, включая якоря.
- Условие готовности: сборка и тесты проходят, замечаний не осталось. Чистый расчёт проверен независимо и в приложении, правила состояния и прав не изменились. Спецификации согласованы. У задачи и обоих планов стоят статус «выполнено» и дата завершения. Все три документа перенесены по [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач), ссылки исправлены и проверены.

## Результаты проверки

Эффекты квитанции отделены от публикации. Неизвестный результат не создаёт подтверждённый ход и не разрешает повторную отправку. [Результаты](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/143-154-penek-results.md) · [Архив](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/materials/penek-143-157-2026-12-14.zip)

Шаги завершены, ревью после исправлений пройдено. Проверены сборка и предусмотренные для задачи сценарии. Состав серий, отдельные проверки со стендами и ограничения перечислены в [сводке проверок](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/143-154-penek-results.md#проверки-всей-серии).
