# План реализации: показывать число измерений ожидания и обработки в отчёте активности

- Номер: 225
- Название: Показывать число измерений ожидания и обработки в отчёте активности
- Статус: выполнено
- Утверждение: [владелец подтвердил 21 декабря 2026 года](../../decisions.md#2026-12-21--начало-реализации-исправлений-кабинета-218226)
- Дата: 2026-12-21
- Дата завершения: 2026-12-21
- Проверка: [повторное ревью и приёмка](../../reviews/218-226-cabinet-fixes.md#приёмка)
- Связанные документы: [задача 225](../../tasks/completed/225-cabinet-latency-samples.md#критерии-приёмки) · [утверждённый план фичи](../../plans/completed/225-cabinet-latency-samples.md) · [решение владельца](../../decisions.md#2026-12-21--утверждение-планов-фич-кабинета-218226) · [замечание 8](../../reviews/072-208-cabinet-admin-owner.md#8-мелкое-в-отчёте-активности-нет-числа-измерений-задержки) · [общая проверка 217](../../tasks/completed/217-cabinet-recovery-and-reports.md#критерии-приёмки)
- Спецификации — [Матрица ролей](../../chat-role-analytics.md#права-на-экраны-и-поля) · [Историческая сводка](../../specs/commands-and-limits.md#историческая-сводка-по-беседе-f92) · [Хранение метрик](../../specs/storage.md#хранение-метрик-f92) · [Обновление аналитики](../../specs/commands-and-limits.md#автоматическое-обновление-аналитики) · [Доступ к кабинету](../../specs/security.md#доступ-к-веб-кабинету)

## Результат выполнения

В итогах активности показаны независимые счётчики замеров. Проверены четыре периода UTC и совместимость с ответом без пары счётчиков. [Сборка и совместная проверка](../../reviews/materials/218-226/checks.md) прошли. Ниже сохранены согласованные шаги и команды проверок.

## Упорядоченные шаги

Вычисления и хранение длительностей остаются прежними. Для проверки новых полей использовать `src/contracts/cabinet-report-response.ts` из [плана 220](220-cabinet-invalid-token-report.md), для проверки обновления — `web/tests/cabinet-stale-values.test.tsx` из [плана 221](221-cabinet-stale-values.md). Критерии 1–2 проверяются на шагах 1 и 3, критерий 3 на шагах 2–3, критерий 4 на шаге 2.

Команды приведены для запуска из корня проекта. Для [проверки границ доступа](../../audit/prompts/container-isolation-audit-prompt.md#L118) использовать изолированный стенд, синтетические данные, сессии сайта и Mini Apps, подмены VK и моделей. Для изменений TypeScript и React применять [write-project-code](../../../.agents/skills/write-project-code/SKILL.md).

### 1. Передать два числа измерений из календарного итога

- **Цель** — сохранить фактическое число измерений каждой длительности от сводки Пенька до общего и локального отчётов. Возвращать `waitingCount` и `processingCount` как десятичные строки вместе с соответствующими средними.
- **Модули и файлы** — `src/core/chat-request-metrics.ts` как источник `waiting.count` и `processing.count`, `src/app/cabinet-reports.ts`, `src/contracts/cabinet-reports.ts` и `src/contracts/cabinet-report-section.ts`. Расширить заполненный итог отчёта владельца и явную проекцию активности. Не добавлять поля в токены или точки графика. Не менять `total: null`.
- **Тесты** — в `tests/chat-request-metrics-report.test.ts` и `tests/cabinet-report-attribution.test.ts` сравнить по два обращения в двух группах. Первая даёт по одному замеру 100 и 250 мс, вторая по два с суммами 200 и 500 мс. Средние одинаковы, счётчики разные. Добавить два замера ожидания при одном замере обработки, полное отсутствие замеров и измеренные 0 мс.
- **Команда проверки** — `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 tests/chat-request-metrics-report.test.ts tests/storage-chat-request-metrics.test.ts tests/cabinet-report-attribution.test.ts tests/application-chat-request-metrics.test.ts`.
- **Готово**, когда сборка и тесты прошли, исходные числа совпадают с итогами бота, формулы и сохранённые данные не изменены.

### 2. Проверить расширение контракта и границы доступа

- **Цель** — обеспечить чтение ответа прежней версии без обоих полей и точную проверку присланной пары независимо от роли.
- **Модули и файлы** — `src/contracts/cabinet-report-response.ts` из 220, `backend/src/cabinet-response.ts` и `web/src/shared/api.ts`. Проверять пару в заполненном итоге `report` и в локальной активности. Различать отсутствие обоих полей и ошибочную неполную пару. Не выдавать неизвестное количество за ноль.
- **Тесты** — в `tests/cabinet-version-compatibility.test.ts` проверить старый ответ, оба поля, одно пропущенное поле, дополнительные поля, отрицательные и дробные значения. Для всех четырёх периодов UTC сравнить владельца и обе локальные роли на одном моменте времени. Проверить соседнюю группу, смену поколения и отзыв роли до завершения чтения. В ответе по токенам не должно появиться новых полей активности.
- **Команда проверки** — `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 tests/cabinet-version-compatibility.test.ts tests/cabinet-report-attribution.test.ts tests/cabinet-live.test.ts tests/web-server.test.ts`.
- **Готово**, когда сборка и тесты прошли, старая и новая версии читают совместимые ответы, недопустимые данные и сведения чужой группы не попадают на экран.

### 3. Показать число рядом с каждым средним

- **Цель** — вывести в сводке отдельные подписи ожидания и обработки с правильным количеством измерений. Сохранить различие между нулём замеров, замером 0 мс и отсутствием данных за период.
- **Модули и файлы** — `web/src/reports/activity/ActivityTable.tsx`, `web/src/reports/reportValues.tsx`, `web/src/reports/ChatReports.tsx` и `web/src/shared/ui/LiveValue.tsx`. Использовать форматирование целых без потери точности и общий механизм обновления. В прежнем ответе без пары показать, что количество неизвестно.
- **Тесты** — создать `web/tests/cabinet-activity.test.tsx` с jsdom. Проверить 0, 1, 2 и большое строковое значение, частичный период и период до начала сбора. Изменить только число измерений при прежнем среднем. Сверить выбор группы и периода на сайте и в Mini Apps, предупреждение при отказе обновления и закрытие данных после отзыва.
- **Команда проверки** — `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 web/tests/cabinet-activity.test.tsx web/tests/cabinet.test.tsx web/tests/chat-participants.test.tsx web/tests/live-value.test.tsx web/tests/cabinet-stale-values.test.tsx`.
- **Готово**, когда сборка и тесты прошли, у каждого среднего собственное основание, виден рост числа при неизменном среднем, данные текущего периода не смешиваются с прежним.

### 4. Ревью и актуализация спецификаций

- **Цель** — сопоставить все критерии с результатами проверок и провести [review](../../../.agents/skills/review/SKILL.md). Зафиксировать выводы по коду, тестам и границам доступа в `docs/reviews/`. Исправить замечания, повторить затронутые проверки и ревью.
- **Модули и файлы** — код и тесты предыдущих шагов. После успешного ревью по [sync-specs](../../../.agents/skills/sync-specs/SKILL.md) уточнить `docs/specs/commands-and-limits.md` и `docs/chat-role-analytics.md` для числа замеров, проверить `docs/specs/storage.md` и `docs/specs/security.md` без миграции и изменения ролей. Обновить `docs/roadmap.md`, `docs/decisions.md` и ссылки в `docs/reviews/README.md`.
- **Итоговая проверка** — сопоставить контрольные суммы длительностей, две пары счётчиков, HTTP и подписи в двух клиентах на тех же периодах UTC. `npm run build && npm test -- --maxWorkers=1 --testTimeout=60000 tests/chat-request-metrics-report.test.ts tests/storage-chat-request-metrics.test.ts tests/cabinet-report-attribution.test.ts tests/application-chat-request-metrics.test.ts tests/cabinet-version-compatibility.test.ts tests/cabinet-live.test.ts tests/web-server.test.ts web/tests/cabinet-activity.test.tsx web/tests/cabinet.test.tsx web/tests/chat-participants.test.tsx web/tests/live-value.test.tsx web/tests/cabinet-stale-values.test.tsx`.
- **Завершение** — в задаче и обоих планах указать статус «выполнено» и фактическую дату завершения. По [правилам хранения](../../project.md#хранение-активных-и-выполненных-задач) перенести документы в `docs/tasks/completed/225-cabinet-latency-samples.md`, `docs/plans/completed/225-cabinet-latency-samples.md` и `docs/impl-plans/completed/225-cabinet-latency-samples.md`. Пересчитать относительные пути в документах, обновить входящие ссылки, включая соседние планы, проверить цели и заголовки.
- **Готово**, когда сборка и тесты прошли, критерии подтверждены, у ревью нет открытых замечаний, спецификации согласованы, расхождения разрешены с владельцем, статусы, даты и ссылки проверены.
