# План реализации: независимая загрузка обработчиков беседы и хранилища чатов

- Номер: 215
- Название: Независимая загрузка обработчиков беседы и хранилища чатов
- Статус: выполнено
- Утверждение: 21 декабря 2026 года владелец утвердил поправку 11 и оба плана в её пределах для локальной реализации.
- Дата: 2026-12-21
- Дата завершения: 2026-12-21
- [Локальное ревью и проверки](../../reviews/201-215-facts-imports.md)
- Связанные документы: [задача](../../tasks/completed/215-penek-module-cycles.md) · [план фичи](../../plans/completed/215-penek-module-cycles.md) · [слои](../../specs/architecture.md#стек-и-слои) · [права](../../specs/security.md#роли-и-проверки) · [аудит](../../audit/prompts/container-isolation-audit-prompt.md#проверки-с-доказательствами)

## Упорядоченные шаги

### 1. Отделить публикацию от выбора действия

- На временной копии выполнить `node scripts/build-esm.mjs`. Снять состав загрузки в новых процессах Node.js с `registerHooks` для четырёх обработчиков и хранилища чатов до изменений и после них.
- В `src/core/message-router/` выделить из `choice-actions.ts` общие операции публикации в новый `choice-publication.ts`. Подключить их в `chat-pins.ts`, `chat-polls.ts`, `reply-actions.ts`, `reply-cards.ts`. Добавить проверку загрузки в новом `tests/penek-module-cycles.test.ts`.
- Запустить `node_modules/.bin/vitest run --maxWorkers=1 tests/penek-module-cycles.test.ts tests/application-{chat-pins,chat-polls,reply-cards,reply-edit}.test.ts tests/gateway-actions.test.ts`. Проверить подтверждения, смену голоса, прежний адресат, оформление, повтор события и неизвестную квитанцию, включая локальный шлюз без кабинета и OpenClaw (178.7–9, 183).
- Условие готовности — сборка и тесты проходят, при импорте одного обработчика остальные и диспетчер не загружены.

### 2. Отделить применение исходных прав от восстановления

- В `src/storage/` перенести `installAuthorities` из `lifecycle-store.ts` в новый `chat-authorities.ts`, подключить оттуда в `chats.ts` и `lifecycle-store.ts`. Обновить допуск в `scripts/check-catalog-boundary.mjs` и проверку запрета в `tests/catalog-boundary.test.ts`.
- Дополнить проверку загрузки хранилища и сценарий прав в `tests/lifecycle-reconciliation.test.ts`. Сверить основания создателя и пригласившего, повтор подключения, отзыв, перезапуск и соседнюю беседу на временной БД (178.1–4, 178.7–9). Запустить `node_modules/.bin/vitest run --maxWorkers=1 tests/{penek-module-cycles,catalog-boundary,lifecycle-reconciliation,authorization-lifecycle,application-lifecycle}.test.ts` и `npm run check:catalog`.
- Условие готовности — сборка и проверки проходят, создание чата не загружает восстановление, повтор не возвращает отозванные права.

### 3. Ревью и актуализация спецификаций

- Применить review к обоим шагам, устранить замечания и повторить проверку. Сверить сравнение импортов, критерии 1–5, локальные прогоны шагов и общую `npm run build`. Отразить границы стенда.
- После успешного ревью выполнить sync-specs. Сверить [каналы](../../specs/channels.md), [архитектуру](../../specs/architecture.md), [инструменты](../../specs/tools.md) и [безопасность](../../specs/security.md), обновить [дорожную карту](../../roadmap.md), [решения](../../decisions.md) и [указатель ревью](../../reviews/README.md).
- Условие готовности — нет неустранённых замечаний или необъяснённых расхождений. Указать даты завершения и статус «выполнено», перенести документы в `docs/tasks/completed/215-penek-module-cycles.md`, `docs/plans/completed/215-penek-module-cycles.md`, `docs/impl-plans/completed/215-penek-module-cycles.md`. Обновить и проверить внутренние и входящие ссылки по [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач).
