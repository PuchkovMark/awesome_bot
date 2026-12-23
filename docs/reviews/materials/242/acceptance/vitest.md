# №242. Сбои полного прогона и контрольные запуски

23 декабря 2026 года · [Проверенная версия и стенд](README.md) · [Выводы ревью](../../../242-cabinet-ux.md#повторная-проверка-23-декабря-2026-года)

В изолированной копии с тестовым образом выполнена команда `CABINET_ACCEPTANCE_IMAGE=awesome-cabinet:183-lab npm test -- --maxWorkers=2`. Прогон 597 файлов занял 2 ч 18 мин 35 с. Из 4 950 тестов прошли 4 190, завершились с ошибкой 700, пропущены 60. Из 700 ошибок на таймер Vitest пришлось 606, на ожидание вложенной сборки ещё 5. В остальных 89 случаях зарегистрированы 87 несовпадений с ожидаемым результатом и две ошибки TypeError. Для части сценариев использовались и внутренние таймеры. Нельзя объяснить все отказы одним превышением времени.

Ниже приведены все 105 файлов, в которых были ошибки. Файлы сверялись целиком с одним исполнителем на тех же исходниках. Для большинства выборок время на тест увеличено до 45–75 секунд. Для некоторых наборов SQLite использовался временный каталог в оперативной памяти. Специальный опыт с пятью вложенными сборками описан [отдельно](README.md#контрольные-эксперименты). Пропущенные тесты не засчитывались как прошедшие.

В 95 файлах отдельные запуски завершились без ошибок. Пять проверок вложенной сборки прошли и со штатным лимитом, когда завершились остальные прогоны. Оставшиеся 20 ошибок в 10 файлах воспроизведены на исходной копии. Общий прогон остаётся неуспешным.

## Остались ошибки

Для сравнения использована сохранённая локальная копия **до начала работ по №242** с исходными изменениями других задач. На ней отдельно запущены те же десять файлов. Во всех двадцати случаях совпали имена сценариев и сообщения об ошибках. Признаков новой причины в №242 по этому сравнению нет. Оно не заменяет проверку остальных тестов на исходной версии.

| Файл | Ошибок в полном прогоне | Из них по таймеру Vitest | Отдельно прошли / упали / пропущены | Наблюдение |
| --- | ---: | ---: | ---: | --- |
| [`tests/application-late-group-corrections.test.ts`](../../../../../tests/application-late-group-corrections.test.ts) | 26 | 21 | 42 / 10 / 0 | В десяти сценариях поздних поправок зарегистрировано два вызова вместо одного. |
| [`tests/application-persona-commands.test.ts`](../../../../../tests/application-persona-commands.test.ts) | 2 | 1 | 2 / 1 / 0 | В контексте персонажа нет ожидаемого сообщения. |
| [`tests/application-questionnaire-routing.test.ts`](../../../../../tests/application-questionnaire-routing.test.ts) | 3 | 3 | 7 / 1 / 0 | При разделении анкет и команд операция уже завершена, а тест ожидает обработку. |
| [`tests/application-response-rate-and-flood.test.ts`](../../../../../tests/application-response-rate-and-flood.test.ts) | 5 | 3 | 4 / 2 / 0 | Не совпали результаты проверки частоты ответов и подавления при всплеске. |
| [`tests/application-vk-image-questions.test.ts`](../../../../../tests/application-vk-image-questions.test.ts) | 12 | 11 | 22 / 1 / 0 | После перезапуска зафиксирован лишний вызов при обработке фотографии. |
| [`tests/application-vk-inbound-durability.test.ts`](../../../../../tests/application-vk-inbound-durability.test.ts) | 3 | 3 | 13 / 1 / 0 | Сценарий с переполнением и локальной командой не закончился за 60 секунд. |
| [`tests/application-vk-presentations.test.ts`](../../../../../tests/application-vk-presentations.test.ts) | 4 | 2 | 3 / 1 / 2 | При подготовке слайдов не произошло ожидаемого обращения за исходником. |
| [`tests/lifecycle-cleanup-coverage.test.ts`](../../../../../tests/lifecycle-cleanup-coverage.test.ts) | 1 | 0 | 5 / 1 / 0 | Не классифицированы восемь объектов миграции 136. |
| [`tests/router-loop-publication.test.ts`](../../../../../tests/router-loop-publication.test.ts) | 2 | 0 | 24 / 1 / 0 | Вместо ожидаемого отказа при полной очереди получено подтверждение постановки. |
| [`tests/storage-personal-data.test.ts`](../../../../../tests/storage-personal-data.test.ts) | 1 | 0 | 7 / 1 / 0 | В перечне проверки нет трёх таблиц миграции 136. |

## Повтор вложенных сборок со штатным лимитом

| Файл | Ошибок в полном прогоне | Из них по таймеру Vitest | Отдельно прошли / упали / пропущены |
| --- | ---: | ---: | ---: |
| [`tests/build-boundaries.test.ts`](../../../../../tests/build-boundaries.test.ts) | 5 | 0 | 5 / 0 / 0 |

## Прошли отдельно

| Файл | Ошибок в полном прогоне | Из них по таймеру Vitest | Отдельно прошли / упали / пропущены |
| --- | ---: | ---: | ---: |
| [`tests/application-address-preferences.test.ts`](../../../../../tests/application-address-preferences.test.ts) | 10 | 7 | 12 / 0 / 0 |
| [`tests/application-autonomous-replies.test.ts`](../../../../../tests/application-autonomous-replies.test.ts) | 9 | 8 | 24 / 0 / 0 |
| [`tests/application-bot-admin-management.test.ts`](../../../../../tests/application-bot-admin-management.test.ts) | 2 | 2 | 8 / 0 / 0 |
| [`tests/application-chat-action-tools.test.ts`](../../../../../tests/application-chat-action-tools.test.ts) | 3 | 3 | 5 / 0 / 0 |
| [`tests/application-chat-control.test.ts`](../../../../../tests/application-chat-control.test.ts) | 2 | 1 | 4 / 0 / 0 |
| [`tests/application-chat-passport.test.ts`](../../../../../tests/application-chat-passport.test.ts) | 6 | 5 | 7 / 0 / 0 |
| [`tests/application-chat-pins.test.ts`](../../../../../tests/application-chat-pins.test.ts) | 13 | 12 | 14 / 0 / 0 |
| [`tests/application-chat-polls.test.ts`](../../../../../tests/application-chat-polls.test.ts) | 31 | 31 | 32 / 0 / 0 |
| [`tests/application-chat-recap.test.ts`](../../../../../tests/application-chat-recap.test.ts) | 35 | 30 | 41 / 0 / 0 |
| [`tests/application-chat-request-metrics.test.ts`](../../../../../tests/application-chat-request-metrics.test.ts) | 1 | 1 | 12 / 0 / 0 |
| [`tests/application-code-mode.test.ts`](../../../../../tests/application-code-mode.test.ts) | 2 | 1 | 22 / 0 / 0 |
| [`tests/application-command-help.test.ts`](../../../../../tests/application-command-help.test.ts) | 12 | 12 | 19 / 0 / 0 |
| [`tests/application-context-cards.test.ts`](../../../../../tests/application-context-cards.test.ts) | 1 | 1 | 7 / 0 / 0 |
| [`tests/application-conversation-topics.test.ts`](../../../../../tests/application-conversation-topics.test.ts) | 12 | 10 | 23 / 0 / 0 |
| [`tests/application-database-backup.test.ts`](../../../../../tests/application-database-backup.test.ts) | 4 | 4 | 9 / 0 / 0 |
| [`tests/application-delegation-context.test.ts`](../../../../../tests/application-delegation-context.test.ts) | 1 | 1 | 3 / 0 / 0 |
| [`tests/application-delegation-result.test.ts`](../../../../../tests/application-delegation-result.test.ts) | 2 | 2 | 4 / 0 / 0 |
| [`tests/application-delegation-web.test.ts`](../../../../../tests/application-delegation-web.test.ts) | 1 | 1 | 4 / 0 / 0 |
| [`tests/application-discussion-threads.test.ts`](../../../../../tests/application-discussion-threads.test.ts) | 9 | 9 | 13 / 0 / 0 |
| [`tests/application-file-creation.test.ts`](../../../../../tests/application-file-creation.test.ts) | 1 | 1 | 22 / 0 / 7 |
| [`tests/application-group-followup.test.ts`](../../../../../tests/application-group-followup.test.ts) | 2 | 2 | 21 / 0 / 0 |
| [`tests/application-group-profile.test.ts`](../../../../../tests/application-group-profile.test.ts) | 12 | 9 | 17 / 0 / 0 |
| [`tests/application-group-reminders.test.ts`](../../../../../tests/application-group-reminders.test.ts) | 2 | 2 | 6 / 0 / 0 |
| [`tests/application-group-reply-gate.test.ts`](../../../../../tests/application-group-reply-gate.test.ts) | 16 | 13 | 26 / 0 / 0 |
| [`tests/application-history-tools.test.ts`](../../../../../tests/application-history-tools.test.ts) | 10 | 9 | 12 / 0 / 0 |
| [`tests/application-journal-decisions.test.ts`](../../../../../tests/application-journal-decisions.test.ts) | 19 | 18 | 38 / 0 / 0 |
| [`tests/application-lifecycle.test.ts`](../../../../../tests/application-lifecycle.test.ts) | 1 | 1 | 12 / 0 / 0 |
| [`tests/application-llm-admission.test.ts`](../../../../../tests/application-llm-admission.test.ts) | 4 | 4 | 16 / 0 / 0 |
| [`tests/application-long-task-delivery.test.ts`](../../../../../tests/application-long-task-delivery.test.ts) | 3 | 3 | 20 / 0 / 0 |
| [`tests/application-long-task.test.ts`](../../../../../tests/application-long-task.test.ts) | 4 | 4 | 21 / 0 / 0 |
| [`tests/application-mixed-attachments.test.ts`](../../../../../tests/application-mixed-attachments.test.ts) | 4 | 3 | 15 / 0 / 0 |
| [`tests/application-mute-status.test.ts`](../../../../../tests/application-mute-status.test.ts) | 2 | 2 | 5 / 0 / 0 |
| [`tests/application-name-address.test.ts`](../../../../../tests/application-name-address.test.ts) | 3 | 2 | 4 / 0 / 0 |
| [`tests/application-natural-pause.test.ts`](../../../../../tests/application-natural-pause.test.ts) | 7 | 6 | 7 / 0 / 0 |
| [`tests/application-natural-requests.test.ts`](../../../../../tests/application-natural-requests.test.ts) | 3 | 2 | 3 / 0 / 0 |
| [`tests/application-new-member-greeting.test.ts`](../../../../../tests/application-new-member-greeting.test.ts) | 2 | 2 | 15 / 0 / 0 |
| [`tests/application-participant-changes.test.ts`](../../../../../tests/application-participant-changes.test.ts) | 1 | 0 | 9 / 0 / 0 |
| [`tests/application-participant-tools.test.ts`](../../../../../tests/application-participant-tools.test.ts) | 4 | 4 | 7 / 0 / 0 |
| [`tests/application-passport-context.test.ts`](../../../../../tests/application-passport-context.test.ts) | 3 | 3 | 11 / 0 / 0 |
| [`tests/application-personal-data.test.ts`](../../../../../tests/application-personal-data.test.ts) | 9 | 8 | 14 / 0 / 0 |
| [`tests/application-product-refusals.test.ts`](../../../../../tests/application-product-refusals.test.ts) | 9 | 8 | 10 / 0 / 0 |
| [`tests/application-profile-updates.test.ts`](../../../../../tests/application-profile-updates.test.ts) | 10 | 8 | 10 / 0 / 0 |
| [`tests/application-questionnaire-access.test.ts`](../../../../../tests/application-questionnaire-access.test.ts) | 5 | 4 | 5 / 0 / 0 |
| [`tests/application-questionnaire-commands.test.ts`](../../../../../tests/application-questionnaire-commands.test.ts) | 5 | 4 | 11 / 0 / 0 |
| [`tests/application-questionnaire-invitations.test.ts`](../../../../../tests/application-questionnaire-invitations.test.ts) | 16 | 11 | 28 / 0 / 0 |
| [`tests/application-questionnaire-management.test.ts`](../../../../../tests/application-questionnaire-management.test.ts) | 2 | 1 | 2 / 0 / 0 |
| [`tests/application-questionnaire-template.test.ts`](../../../../../tests/application-questionnaire-template.test.ts) | 8 | 8 | 8 / 0 / 0 |
| [`tests/application-recap-hy4.test.ts`](../../../../../tests/application-recap-hy4.test.ts) | 3 | 2 | 3 / 0 / 0 |
| [`tests/application-recap-recovery.test.ts`](../../../../../tests/application-recap-recovery.test.ts) | 1 | 1 | 2 / 0 / 0 |
| [`tests/application-recovery-explanation.test.ts`](../../../../../tests/application-recovery-explanation.test.ts) | 1 | 1 | 9 / 0 / 0 |
| [`tests/application-reminder-tools.test.ts`](../../../../../tests/application-reminder-tools.test.ts) | 2 | 1 | 9 / 0 / 0 |
| [`tests/application-reminders.test.ts`](../../../../../tests/application-reminders.test.ts) | 40 | 31 | 55 / 0 / 0 |
| [`tests/application-reply-cards.test.ts`](../../../../../tests/application-reply-cards.test.ts) | 7 | 6 | 21 / 0 / 0 |
| [`tests/application-reply-edit.test.ts`](../../../../../tests/application-reply-edit.test.ts) | 18 | 15 | 19 / 0 / 0 |
| [`tests/application-reply-forms.test.ts`](../../../../../tests/application-reply-forms.test.ts) | 1 | 1 | 11 / 0 / 0 |
| [`tests/application-reply-reactions.test.ts`](../../../../../tests/application-reply-reactions.test.ts) | 5 | 4 | 8 / 0 / 0 |
| [`tests/application-request-quota.test.ts`](../../../../../tests/application-request-quota.test.ts) | 1 | 1 | 1 / 0 / 0 |
| [`tests/application-response-recovery.test.ts`](../../../../../tests/application-response-recovery.test.ts) | 21 | 21 | 40 / 0 / 0 |
| [`tests/application-search-arguments.test.ts`](../../../../../tests/application-search-arguments.test.ts) | 11 | 11 | 11 / 0 / 0 |
| [`tests/application-search-privacy.test.ts`](../../../../../tests/application-search-privacy.test.ts) | 4 | 3 | 11 / 0 / 0 |
| [`tests/application-semantic-index.test.ts`](../../../../../tests/application-semantic-index.test.ts) | 2 | 2 | 4 / 0 / 0 |
| [`tests/application-single-vk-reply.test.ts`](../../../../../tests/application-single-vk-reply.test.ts) | 1 | 1 | 13 / 0 / 0 |
| [`tests/application-subagent-model.test.ts`](../../../../../tests/application-subagent-model.test.ts) | 4 | 2 | 6 / 0 / 0 |
| [`tests/application-summary-worker.test.ts`](../../../../../tests/application-summary-worker.test.ts) | 3 | 2 | 3 / 0 / 0 |
| [`tests/application-vk-documents.test.ts`](../../../../../tests/application-vk-documents.test.ts) | 1 | 1 | 13 / 0 / 2 |
| [`tests/application-vk-forwards.test.ts`](../../../../../tests/application-vk-forwards.test.ts) | 7 | 6 | 8 / 0 / 0 |
| [`tests/application-vk-image-generation.test.ts`](../../../../../tests/application-vk-image-generation.test.ts) | 19 | 18 | 33 / 0 / 1 |
| [`tests/application-vk-reconnection.test.ts`](../../../../../tests/application-vk-reconnection.test.ts) | 8 | 8 | 11 / 0 / 0 |
| [`tests/application-vk-reply-recipient.test.ts`](../../../../../tests/application-vk-reply-recipient.test.ts) | 12 | 12 | 12 / 0 / 0 |
| [`tests/application-vk-voice.test.ts`](../../../../../tests/application-vk-voice.test.ts) | 22 | 22 | 25 / 0 / 0 |
| [`tests/application-vk-web-photos.test.ts`](../../../../../tests/application-vk-web-photos.test.ts) | 3 | 0 | 6 / 0 / 0 |
| [`tests/application-web-search.test.ts`](../../../../../tests/application-web-search.test.ts) | 19 | 16 | 22 / 0 / 0 |
| [`tests/bot-service-notices.test.ts`](../../../../../tests/bot-service-notices.test.ts) | 1 | 1 | 1 / 0 / 0 |
| [`tests/bot-service-restart.test.ts`](../../../../../tests/bot-service-restart.test.ts) | 2 | 2 | 7 / 0 / 0 |
| [`tests/context-dist.test.ts`](../../../../../tests/context-dist.test.ts) | 1 | 1 | 1 / 0 / 0 |
| [`tests/context-persona.test.ts`](../../../../../tests/context-persona.test.ts) | 2 | 2 | 8 / 0 / 0 |
| [`tests/delegation-go-comparison.test.ts`](../../../../../tests/delegation-go-comparison.test.ts) | 1 | 1 | 1 / 0 / 1 |
| [`tests/eslint-environments.test.ts`](../../../../../tests/eslint-environments.test.ts) | 1 | 1 | 1 / 0 / 0 |
| [`tests/eslint-imports-and-tests.test.ts`](../../../../../tests/eslint-imports-and-tests.test.ts) | 2 | 2 | 3 / 0 / 0 |
| [`tests/eslint-unused.test.ts`](../../../../../tests/eslint-unused.test.ts) | 1 | 1 | 8 / 0 / 0 |
| [`tests/evals-cli.test.ts`](../../../../../tests/evals-cli.test.ts) | 3 | 1 | 5 / 0 / 0 |
| [`tests/evals-runner.test.ts`](../../../../../tests/evals-runner.test.ts) | 64 | 63 | 193 / 0 / 0 |
| [`tests/image-generation-for-slides.test.ts`](../../../../../tests/image-generation-for-slides.test.ts) | 1 | 1 | 4 / 0 / 0 |
| [`tests/owner-command-parity.test.ts`](../../../../../tests/owner-command-parity.test.ts) | 7 | 5 | 9 / 0 / 0 |
| [`tests/platform-imports.test.ts`](../../../../../tests/platform-imports.test.ts) | 1 | 1 | 62 / 0 / 0 |
| [`tests/product-search.test.ts`](../../../../../tests/product-search.test.ts) | 1 | 1 | 32 / 0 / 0 |
| [`tests/storage-questionnaire-profile.test.ts`](../../../../../tests/storage-questionnaire-profile.test.ts) | 1 | 1 | 8 / 0 / 0 |
| [`tests/storage-reminders.test.ts`](../../../../../tests/storage-reminders.test.ts) | 1 | 1 | 15 / 0 / 0 |
| [`tests/storage-semantic-history.test.ts`](../../../../../tests/storage-semantic-history.test.ts) | 1 | 1 | 3 / 0 / 0 |
| [`tests/vk-private-bridge.test.ts`](../../../../../tests/vk-private-bridge.test.ts) | 2 | 1 | 4 / 0 / 0 |
| [`tests/vk-private-stalled-turn.test.ts`](../../../../../tests/vk-private-stalled-turn.test.ts) | 1 | 1 | 5 / 0 / 0 |
| [`tests/web-search.test.ts`](../../../../../tests/web-search.test.ts) | 1 | 1 | 36 / 0 / 0 |
| [`web/tests/chat-participants.test.tsx`](../../../../../web/tests/chat-participants.test.tsx) | 1 | 1 | 13 / 0 / 0 |
| [`web/tests/owner-chat-controls.test.tsx`](../../../../../web/tests/owner-chat-controls.test.tsx) | 1 | 1 | 5 / 0 / 0 |
