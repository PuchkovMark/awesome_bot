# План реализации 142 — Связи ответов и различимость тёзок в контексте Пенька

- Номер: 142
- Название: Связи ответов и различимость тёзок в контексте Пенька
- Статус: утверждено
- Дата: 2026-12-13
- Утверждение: 2026-12-13 [владелец подтвердил все планы реализации 140–157](../decisions.md#2026-12-13--утверждение-планов-реализации-с-140-по-157).
- Дата завершения: —
- Связанные документы: [Задача 142](../tasks/142-reply-context-and-speakers.md#критерии-приёмки) · [Утверждённый план фичи](../plans/142-reply-context-and-speakers.md) · [Подтверждение владельца](../decisions.md#2026-12-13--утверждение-планов-фич-с-140-по-157) · [Метки авторов](../specs/context.md#метки-групповых-авторов-f211) · [Публикация](../specs/security.md#метки-авторов-и-публикация-f211) · [Адресат](../specs/tools.md#выбор-адресата-ответа) · [Оценка](../specs/evals.md#различение-авторов-f211)

## Упорядоченные шаги

Контрольный пример — [две одинаковые переписки с разными родителями](../research/penek-audit-2026-12-13.md#почему-двух-саш-нельзя-надёжно-различить). Область работы ограничена уже видимыми репликами. Чтение предков за пределами окна остаётся в [129](129-recall-discussion-threads.md).

Пути даны от корня проекта. Каждый шаг оставляет рабочую сборку и оформляется отдельным коммитом. В автоматических тестах внешние сервисы, VK и модель подменяются. Для `eval:local` нужен результат сборки текущей версии и новый путь отчёта. Порядок проверок — по [правилам проекта](../project.md#проверка-и-документация).

### 1. Сохранить видимые связи в исходном окне

- Цель: По данным журнала сопоставлять родителя с уже включённой записью того же чата и поколения. Выдать локальное обозначение строки, отдельно сохранить `authorLabel` и `bot`. Учитывать сериализованные байты связей при отборе и сокращении. Не выдавать идентификаторы платформы. Критерии 1, 3.
- Модули и файлы: `src/storage/context-reader.ts`, `src/storage/context-types.ts`, `src/core/context/format.ts`, `src/core/context/builder.ts`, `src/core/context/budget.ts`.
- Тесты: В паре «пикник или кино» переставить единственную связь и восстановить правильный предмет по первому запросу. Добавить удалённого родителя, чужой чат с таким же номером, собственный вопрос и край бюджета. Запустить `npm test -- tests/context-message-reader.test.ts tests/context-format.test.ts tests/context-builder.test.ts tests/context-budget.unit.test.ts tests/context-order.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Можно определить смысл «второй» в обеих копиях. При исключении родителя нет висячей ссылки или ложной подстановки. Личка сохраняет формат.

### 2. Сохранить авторство при чтениях и сокращении

- Цель: Проверить пути с `omitAuthorLabel` и удалением `authorLabel` при выдаче `ref`. Сохранить метки оставшихся видимых авторов в обычной и гибридной выдаче, после Code Mode, `finish` и восстановления. Бюджет пересчитывать с реальной сериализацией. Не превращать обозначение связи в разрешение на отправку. Критерии 2, 3.
- Модули и файлы: `src/tools/history.ts`, `src/tools/history-hybrid.ts`, `src/tools/reading-references.ts`, `src/app/model-tools.ts`, `src/core/message-router/author-label-disclosure.ts`.
- Тесты: Проверить шесть тестовых меток двух Саш, отсутствие метки в старой записи и отсечение источника. Сверить доступные цели `respond_to` отдельно от ссылок на строки. Запустить `npm test -- tests/history-tools.unit.test.ts tests/storage-history-tools.test.ts tests/application-code-mode.test.ts tests/application-history-tools.test.ts tests/application-vk-reply-recipient.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Для видимых реплик сохранена различимость. Непоказанный источник не попадает в разрешённые цели, а размер не превышен.

### 3. Проверить текст и получателя на всём маршруте

- Цель: Добавить перестановки и неопределённое имя в оценку. Сверять набор фактически показанных служебных обозначений с фильтром публикации до первой части. Проверить отказ при отзыве до отправки. Критерии 1–4.
- Модули и файлы: `src/core/message-router/publication-service.ts`, `src/core/message-router/author-label-disclosure.ts`, `src/evals/scenarios.ts`, `src/evals/author-label-prompt.ts`.
- Тесты: новый файл `tests/application-reply-context.test.ts`. Для двух тёзок, реплики Пенька и цитаты проверить смысл и адресата, попытку напечатать метку во второй части и предметное совпадение с обозначением. На синтетических авторах отдельно оценить основную модель с тестовым транспортом. Запустить `npm test -- tests/application-reply-context.test.ts tests/application-vk-reply-recipient.test.ts tests/application-personal-data.test.ts tests/evals-scenarios.test.ts`. Запустить `npm run eval:local -- --out /tmp/penek-142-$(date +%s).json`. Сравнить входы и адресатов по обеим перестановкам.
- Условие готовности: `npm run build` и указанные проверки проходят. Ни одна часть не раскрывает служебные обозначения. При неразрешимой неоднозначности допустимо уточнение.

### 4. Ревью и актуализация спецификаций

- Цель: сверить критерии 1–4 с результатами шагов через `review`. Устранить замечания, повторить проверки и ревью. После успешного ревью выполнить `sync-specs`. Необъяснённые расхождения вынести на решение владельца.
- Модули и файлы: проверить все изменения предыдущих шагов. Уточнить `docs/specs/context.md`, `docs/specs/security.md`, `docs/specs/evals.md` и границу ссылок в `docs/specs/tools.md`. Обновить `docs/roadmap.md` и `docs/decisions.md`. Конечные пути документов — `docs/tasks/completed/142-reply-context-and-speakers.md`, `docs/plans/completed/142-reply-context-and-speakers.md`, `docs/impl-plans/completed/142-reply-context-and-speakers.md`.
- Тесты: на итоговой версии подтвердить `npm run build` и `npm test -- tests/context-message-reader.test.ts tests/context-format.test.ts tests/context-builder.test.ts tests/context-budget.unit.test.ts tests/context-order.test.ts tests/history-tools.unit.test.ts tests/storage-history-tools.test.ts tests/application-code-mode.test.ts tests/application-history-tools.test.ts tests/application-vk-reply-recipient.test.ts tests/application-reply-context.test.ts tests/application-personal-data.test.ts tests/evals-scenarios.test.ts`. Полный `npm test` нужен из-за общего изменения формата группового контекста и проверки публикации. После переноса проверить относительные ссылки в трёх документах и все входящие ссылки по репозиторию, включая якоря.
- Условие готовности: сборка и тесты проходят, замечаний не осталось. Различимость проверена на фактическом входе и выходе. Правила выбора цели не расширены. Спецификации согласованы. У задачи и обоих планов стоят статус «выполнено» и дата завершения. Все три документа перенесены по [правилам хранения](../project.md#хранение-активных-и-выполненных-задач), ссылки исправлены и проверены.
