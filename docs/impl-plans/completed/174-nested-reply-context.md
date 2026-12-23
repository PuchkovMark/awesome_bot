# План реализации 174 — Восстанавливать продолжение ветки за пределами окна

- Номер: 174
- Название: Восстанавливать продолжение ветки за пределами окна
- Статус: выполнено
- Утверждение: 2026-12-14 [владелец утвердил планы реализации 173–177](../../decisions.md#2026-12-14--утверждение-планов-реализации-173177).
- Дата: 2026-12-14
- Дата завершения: 2026-12-14
- Связанные документы: [Задача](../../tasks/completed/174-nested-reply-context.md) · [План фичи](../../plans/completed/174-nested-reply-context.md) · [Дорожная карта](../../roadmap.md#как-пеньку-удерживать-нить-беседы) · [Утверждение планов фич](../../decisions.md#2026-12-14--утверждение-планов-фич-173177) · [Контекст](../../specs/context.md#память-о-темах-разговора) · [Хранилище](../../specs/storage.md#чтение-истории-инструментами-f63) · [Восстановление](../../specs/agent-loop.md#восстановление-ответа) · [Оценки](../../specs/evals.md#многоходовые-диалоги-в-группе) · [Ревью](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/174-nested-reply-context.md) · [Приёмка владельцем](../../decisions.md#2026-12-14--приёмка-задач-173175)

## Упорядоченные шаги

Использовать сверку из [173](173-meeting-evidence.md). Сравнивать три состояния одной беседы — развязка в окне, только в журнале и отсутствует. Номер исходного предложения и развязки тестируемый поиск не получает.

Для каждого шага использовать синтетический журнал, временную БД и подмены VK и моделей. После сборки и проверок зафиксировать этап реализации отдельным коммитом. [Серии с провайдером](../../specs/architecture.md#клиент-модели-f21) требуют отдельного согласования данных и пределов расхода. Результаты подмен и свободные ответы оценивать раздельно.

### 1. Ограничить чтение ветки с обеих сторон

- Цель: Вернуть действительных предков и продолжение от найденного начала. Оставить публичные пределы инструментов истории прежними.
- Модули и файлы: `src/storage/context-reader.ts` (`thread`), `src/storage/conversation-topics.ts` (`decisionRows`), `tests/context-message-reader.test.ts`, `tests/storage-conversation-topics.test.ts`.
- Тесты: Выделить внутреннее чтение из существующего обхода. Для четырёх разных опор читать до 13 строк на ветку, до четырёх переходов к родителям. Проверять следующую строку сверх предела и свежие прямые ответы в широкой ветке. Объединять повторные опоры по ссылкам. Проверить вход из середины, соседнюю подветку, 1–4 перехода, пятого предка, 13/14 строк, удаление середины и запись после вопроса с ранней датой. Запустить `npm test -- tests/context-message-reader.test.ts tests/storage-conversation-topics.test.ts tests/storage-history-tools.test.ts tests/application-journal-decisions.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Родитель предшествует ребёнку, все сообщения строго раньше вопроса и доступны в текущем подключении. Нет склейки через пропуск. Видны причины неполноты, служебная строка сверх предела не увеличивает выдачу. Критерии 2, 4–5.

### 2. Связать вопрос с развязкой или списком

- Цель: Применить одно чтение к встрече, источникам карточки и явной цитате выбора до первого запроса, включая вопрос без слова «итог».
- Модули и файлы: `src/storage/conversation-topics.ts`, `src/app/conversation-topics.ts`, `src/app/model-tools.ts`, `tests/application-journal-decisions.test.ts`, `tests/application-discussion-threads.test.ts` и `tests/application-reply-context.test.ts`.
- Тесты: Ввести ветку 19:00 → предложение 20:00 → согласие, отказ или отсутствие ответа после 320 посторонних строк. Сравнить с устаревшими саммари и карточкой. Для «Второй» после 230 строк переставить родителя между списком с бором и кинотеатрами. Включить двух Саш, доставленную реплику Пенька, неподтверждённую отправку, служебное извещение и черновик. Запустить `npm test -- tests/application-journal-decisions.test.ts tests/application-discussion-threads.test.ts tests/application-reply-context.test.ts tests/application-topic-conflicts.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Предложение, согласие и фактический конец различимы. Выбор меняет смысл при смене родителя. Из собственных ответов учтены лишь подтверждённые разговорные сообщения. Критерии 1–3.

### 3. Сохранить связь в тесном запросе

- Цель: Упаковать минимальную связанную группу раньше дальнего фона. Отмечать неполноту по тому, что осталось в конкретном запросе.
- Модули и файлы: `src/app/topic-decision.ts`, `src/app/model-tools.ts`, `src/app/model-tools/reply-recovery.ts`, `src/core/context/visible-labels.ts`, `src/core/context/thread-guidance.ts`, `tests/application-reply-overflow.test.ts`, `tests/application-reply-recovery.test.ts`.
- Тесты: Сверить порядок и локальные `line` и `replyTo` после удаления строк. Проверить общие 8 × 240 знаков и 2 048 единиц, полный размер с инструментами и выходом, отрицание в середине длинной реплики, потерю финала, компактное окно, `finish` и переполнение после инструмента. Выставлять `checkedDecision` и указание об окончании чтения только для действительно проверенного материала. Запустить `npm test -- tests/application-reply-overflow.test.ts tests/application-reply-recovery.test.ts tests/application-reply-recovery-eval.test.ts tests/context-budget.test.ts tests/context-format.test.ts tests/application-journal-decisions.test.ts`.
- Условие готовности: `npm run build` и указанные проверки проходят. Нет висячих ссылок, ложной полноты или искусственного согласия. При пропуске доступно разрешённое дочитывание в пределах оставшихся шагов. Финал не открывает инструменты. Однозначная сохранившаяся пара пригодна для ответа. Критерий 4.

### 4. Проверить актуальность и получателя

- Цель: Зарегистрировать все показанные источники для последующих обращений и проверки публикации. Считать ошибки поиска отдельно от ошибок смысла.
- Модули и файлы: `src/app/model-tools.ts` (`exposedMaterial`), `src/app/conversation-topics.ts`, `tests/application-history-retention.test.ts`, `tests/application-discussion-threads.test.ts`, `tests/application-reply-recovery-eval.test.ts`.
- Тесты: Удалить источник до чтения, после подбора и до отправки. Проверить срок, другое подключение, соседний чат, повтор, карточку без изменения и новую реплику за отсечкой. На трёх состояниях беседы сверить 10 положительных и 2 защитные проверки из аудита. Записать состав каждого входа, упущенные развязки, смешения, ненужные уточнения, чтения, задержку, адресата и квитанцию. Запустить `npm test -- tests/application-history-retention.test.ts tests/application-discussion-threads.test.ts tests/application-reply-recovery-eval.test.ts tests/application-vk-reply-recipient.test.ts tests/application-topic-conflicts.test.ts`. После сборки выполнить `npm run eval:local -- --out "$(mktemp -d)/local.json"` и `npm run eval:local -- --group-dialogue-pairs --mock --with-application --out "$(mktemp -d)/pairs.json"`.
- Условие готовности: `npm run build` и указанные проверки проходят. Отзыв останавливает зависимый ответ. При явной цитате выбор связан с исходным списком Пенька через проверенного родителя. Ответ адресован спросившему. Смысл 20:00 при принятии и 19:00 при отказе или одном предложении проверяется отдельно от подмен. Критерии 1–6.

### 5. Ревью и актуализация спецификаций

- Цель: провести `review` по критериям задачи, исправить замечания и повторить ревью. После успешной проверки выполнить `sync-specs`.
- Модули и файлы: изменения предыдущих шагов, `docs/specs/context.md`, `docs/specs/storage.md`, `docs/specs/agent-loop.md`, `docs/specs/evals.md`, `docs/roadmap.md`, `docs/decisions.md`, новый отчёт `docs/reviews/174-nested-reply-context.md` и [указатель](../../reviews/README.md). Материалы проверки положить в `docs/reviews/materials/`. Конечные пути трёх документов — `docs/tasks/completed/174-nested-reply-context.md`, `docs/plans/completed/174-nested-reply-context.md`, `docs/impl-plans/completed/174-nested-reply-context.md`.
- Тесты: `npm test -- tests/context-message-reader.test.ts tests/storage-conversation-topics.test.ts tests/application-journal-decisions.test.ts tests/application-discussion-threads.test.ts tests/application-reply-recovery.test.ts tests/application-reply-overflow.test.ts tests/application-history-retention.test.ts`. Из-за общего пути сборки и восстановления контекста провести полный `npm test`. Сверить результаты всех шагов на итоговой версии по [правилам проверки](../../project.md#проверка-и-документация).
- Условие готовности: `npm run build` и проверки проходят. Проверены вложенные ответы, список за пределами окна, неполнота и отзыв вплоть до отправки. Нет открытых замечаний ревью. Расхождения с планом разрешены владельцем, спецификации согласованы. Только после выполнения критериев поставить «выполнено», указать даты завершения, перенести три документа вместе, обновить и проверить внутренние и входящие ссылки по [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач).
