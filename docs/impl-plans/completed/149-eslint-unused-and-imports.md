# План реализации 149 — ESLint для неиспользуемого кода, импортов и окружений

- Номер: 149
- Название: ESLint для неиспользуемого кода, импортов и окружений
- Статус: выполнено
- Дата: 2026-12-13
- Утверждение: 2026-12-13 [владелец подтвердил все планы реализации 140–157](../../decisions.md#2026-12-13--утверждение-планов-реализации-с-140-по-157).
- Дата завершения: 2026-12-14
- Связанные документы: [Задача 149](../../tasks/completed/149-eslint-unused-and-imports.md#критерии-приёмки) · [Утверждённый план фичи](../../plans/completed/149-eslint-unused-and-imports.md) · [Подтверждение владельца](../../decisions.md#2026-12-13--утверждение-планов-фич-с-140-по-157) · [Стиль кода](../../code-style.md) · [Проверка и документация](../../project.md#проверка-и-документация) · [Стек и слои](../../specs/architecture.md#стек-и-слои)

## Упорядоченные шаги

База сравнения — [замер на 896 файлах](../../audit/reports/penek-code-quality-2026-12-13.md#как-измеряли). Дополнительные пакеты из предложения проверяются на закреплённых Node.js, ESLint и TypeScript. Не устанавливать второй тестовый раннер. Установка зависимостей относится к будущей реализации.

Пути даны от корня проекта. Каждый шаг оставляет рабочую сборку и оформляется отдельным коммитом. В автоматических тестах внешние сервисы, VK и модель подменяются. Порядок проверок — по [правилам проекта](../../project.md#проверка-и-документация).

### 1. Проверить окружения и согласованность формата

- Цель: Разделить действующую конфигурацию по JS, TS, TSX, Node.js, браузеру и тестам. Проверить совместимость `globals` и `eslint-config-prettier`, сохранить действующие исключения и правило платформенных импортов. Не давать всем TSX-файлам доступ к серверным именам из-за конфигурации сборщика. Критерии 3–5.
- Модули и файлы: `eslint.config.mjs`, `package.json`, `package-lock.json`, `tsconfig.json`, `web/tsconfig.json`, `scripts/eslint/platform-imports.mjs`.
- Тесты: новый файл `tests/eslint-environments.test.ts`. Через ESLint на контрольных путях проверить Node.js, браузер, скрипты и тесты, в том числе запрещённый импорт через тип, реэкспорт и динамический путь. Сверить итоговую конфигурацию на TSX и MJS. Запустить `npm test -- tests/eslint-environments.test.ts tests/platform-imports.test.ts tests/esm.test.ts`. Запустить `npm run lint` и `npm run format:check`.
- Условие готовности: `npm run build` и указанные проверки проходят. Корректные окружения проходят lint и формат, платформенное нарушение по-прежнему блокирует сборку.

### 2. Проверять пропущенные аргументы и импорты

- Цель: Для TypeScript оставить одно профильное правило с проверкой всех аргументов и переменных ошибки. Разрешать начальный `_` только для пропуска обязательной позиции, используемый аргумент называть по смыслу. Сверить вызывающие места трёх фабрик `connection`, убрать лишнее в частных сигнатурах. Обработать реальные срабатывания в рамках того же изменения. Критерии 1, 2.
- Модули и файлы: `eslint.config.mjs`, `src/storage/chat-control-store.ts`, `src/storage/context-state-reader.ts`, `src/storage/trace-store.ts`, `tests/agent-loop-retries.test.ts`, `tests/llm-client.test.ts`.
- Тесты: новый файл `tests/eslint-unused.test.ts`. Проверить один сигнал на забытый импорт, локальную переменную, первый аргумент и ошибку. Проверить пропуск обязательного параметра и чтение параметра с подчёркиванием. Сверить все ранее найденные места с CSV. Запустить `npm test -- tests/eslint-unused.test.ts tests/storage-chat-control.test.ts tests/context-message-reader.test.ts tests/storage-traces.test.ts tests/agent-loop-retries.test.ts tests/llm-client.test.ts`. Запустить `npm run typecheck` и `npm run lint`.
- Условие готовности: `npm run build` и указанные проверки проходят. Три `connection` не остаются необъяснёнными, типы и вызывающие места согласованы. Изменения публичных контрактов и глобальные подавления отсутствуют.

### 3. Проверить разрешение путей и одиночный запуск теста

- Цель: Оценить `eslint-plugin-import-x` с разрешением обоих TS-проектов, а правила Vitest — на фактических импортах из `vitest`. Сопоставить с предложенным `eslint-plugin-jest`. Подключать совместимые правила без дублирования. Сохранить внутренние пути TypeScript без расширения и корректный выпуск ESM. Критерии 3–5.
- Модули и файлы: `eslint.config.mjs`, `package.json`, `package-lock.json`, `scripts/build-esm.mjs`, `vitest.config.ts`, `vitest.queue-load.config.ts`, `web/vite.config.ts`.
- Тесты: новый файл `tests/eslint-imports-and-tests.test.ts`. Проверить отсутствующий и повторный путь, типизированный импорт, допустимый динамический путь, MJS, `.only` в TS и TSX, обычный запуск и параметризованный тест. Негативные фрагменты должны оставаться входом теста, а не реальными отключениями набора. Запустить `npm test -- tests/eslint-imports-and-tests.test.ts tests/platform-imports.test.ts tests/esm.test.ts web/tests/cabinet.test.tsx`. Выполнить `npm run lint`, `npm run format:check` и `npm test` из-за общих настроек проверки и правок в тестах.
- Условие готовности: `npm run build` и указанные проверки проходят. Штатная проверка обнаруживает одиночный тест. Обычные тесты, сборка клиента и сервера не требуют конфликтующих исправлений.

### 4. Ревью и актуализация спецификаций

- Цель: сверить критерии 1–5 с результатами шагов через `review`. Устранить замечания, повторить проверки и ревью. После успешного ревью выполнить `sync-specs`. Необъяснённые расхождения вынести на решение владельца.
- Модули и файлы: проверить все изменения предыдущих шагов. Обновить `docs/code-style.md` и `docs/project.md`. Убедиться, что требования `docs/specs/architecture.md` к границам и стеку сохранены. Обновить `docs/roadmap.md` и `docs/decisions.md`. Конечные пути документов — `docs/tasks/completed/149-eslint-unused-and-imports.md`, `docs/plans/completed/149-eslint-unused-and-imports.md`, `docs/impl-plans/completed/149-eslint-unused-and-imports.md`.
- Тесты: на итоговой версии подтвердить `npm run build` и `npm test -- tests/eslint-environments.test.ts tests/platform-imports.test.ts tests/esm.test.ts tests/eslint-unused.test.ts tests/storage-chat-control.test.ts tests/context-message-reader.test.ts tests/storage-traces.test.ts tests/agent-loop-retries.test.ts tests/llm-client.test.ts tests/eslint-imports-and-tests.test.ts web/tests/cabinet.test.tsx`. Сверить полный `npm test` на итоговых общих настройках. После переноса проверить относительные ссылки в трёх документах и все входящие ссылки по репозиторию, включая якоря.
- Условие готовности: сборка и тесты проходят, замечаний не осталось. По каждому пакету указан фактический результат проверки. В проекте сохранены Vitest, Prettier и собственная проверка границ. Спецификации согласованы. У задачи и обоих планов стоят статус «выполнено» и дата завершения. Все три документа перенесены по [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач), ссылки исправлены и проверены.

## Результаты проверки

Обязательны правила для импортов, неиспользуемых имён и тестов Vitest. Окружения клиента и сервера разделены. [Результаты](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/151-eslint-rules.md) · [Архив](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/materials/penek-143-157-2026-12-14.zip)

Шаги завершены, ревью после исправлений пройдено. Проверены сборка и предусмотренные для задачи сценарии. Состав серий, отдельные проверки со стендами и ограничения перечислены в [сводке проверок](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/143-154-penek-results.md#проверки-всей-серии).
