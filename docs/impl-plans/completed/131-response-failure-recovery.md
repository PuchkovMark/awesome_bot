# План реализации 131 — Восстановление ответа при сбое и понятное уведомление о причине

- Номер: 131
- Название: Восстановление ответа при сбое и понятное уведомление о причине
- Статус: выполнено
- Дата: 2026-12-14
- Утверждение: 2026-12-14 владелец подтвердил выполнение в пределах критериев задачи. [Решение](../../decisions.md#2026-12-14--проверка-задач-128134)
- Дата завершения: 2026-12-14
- Связанные документы: [Задача](../../tasks/completed/131-response-failure-recovery.md#критерии-приёмки) · [План фичи](../../plans/completed/131-response-failure-recovery.md) · [Цикл](../../specs/agent-loop.md#реализованный-текстовый-цикл-f22) · [Контекст](../../specs/context.md#слои-контекста) · [Расходы](../../specs/commands-and-limits.md#бюджет-расходов)

## Упорядоченные шаги

Каждый шаг завершается сборкой `npm run build` и указанными проверками. В тестах подменяем модель и VK. При отдельной проверке основной модели отправляем только синтетические данные, доставка остаётся тестовой.

### 1. Сохранить исход и рассчитать резерв

В `src/llm/opencode.ts`, `src/core/context/budget.ts` и пути допуска в `src/core/agent-loop/service.ts` различать пустой текст, исчерпание по расходу и подтверждённый обрыв. Запустить `npm test -- tests/llm-response.test.ts tests/agent-loop-resources.test.ts tests/application-token-budget.test.ts`. Проверить окно и расход каждого вызова, длинный ответ за один вызов и ограниченный резерв.

### 2. Продолжить чтение или ответ

В цикле, `src/app/model-tools.ts`, `src/tools/history.ts` и `src/app/document-tools.ts` ограничить продолжение фактическим продвижением и оставшимся временем. Добавить `tests/application-response-recovery.test.ts`. Запустить его вместе с `tests/agent-loop-retries.test.ts`, `tests/agent-loop-deadline.test.ts` и `tests/application-vk-documents.test.ts` через `npm test --`. Готовность определяют последняя подсказка за пределом окна, два обрыва без повторов, реальное чтение 40 минут после пустого выхода и отсутствие повторного действия.

### 3. Проверить доставку и диагностику

Сверить `src/core/message-router/publication.ts`, `src/core/message-router/publication-service.ts` и трассировку. Выполнить `npm test -- tests/application-response-recovery.test.ts tests/application-trace-evidence.test.ts tests/agent-loop-outcomes.test.ts` и `npm run eval:local`. Проверить исходы 5–9, включая молчание и потерю источника, раздельно наблюдать попытки и доставку. На основной модели проверить синтетический поиск и простой вопрос после обрыва.

### 4. Ревью и актуализация спецификаций

Пройти `review`, устранить замечания и повторить проверку. Выполнить `npm run build`, `npm run lint` и `npm test`, поскольку меняется общий путь ответа. После проверки критериев выполнить `sync-specs` для документов `docs/specs/` (agent-loop.md, context.md, commands-and-limits.md и evals.md), обновить дорожную карту и журнал решений. При успешной приёмке записать статус и дату, проверить ссылки и перенести документы по [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач).

- `docs/tasks/completed/131-response-failure-recovery.md`
- `docs/plans/completed/131-response-failure-recovery.md`
- `docs/impl-plans/completed/131-response-failure-recovery.md`

## Проверка 14 декабря 2026 года

Проверены два обрыва, пустые ответы при разных причинах, переход к меньшей порции истории и документа, исходы по сроку, отзыву и бюджету. В двух составных опытах на модели первый пустой ответ подменён, реальная повторная попытка доставлена ровно один раз. Подробные причины уведомлений сверены с тестами очереди.

[Результаты и ограничения](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/128-134-recheck-2026-12-14.md) · [Архив опытов](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/materials/128-134-recheck-2026-12-14.zip)
