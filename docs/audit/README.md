# Аудиты Пенька и VK

В [prompts](prompts/) лежат задания для повторного аудита. В [reports](reports/) собраны отчёты, измерения, архивы экспериментов и результаты проверок после исправлений.

## Поведение Пенька

[Промпт аудита Пенька](prompts/penek-audit-prompt.md) · [Предварительный опыт с местом и временем встречи](reports/penek-meeting-probe.md) · [Исследование инструментов, задача 139](../research/139-harness-tools.md)

| Дата | Отчёт | Материалы | Задачи по итогам |
| --- | --- | --- | --- |
| 14 декабря 2026 | [Повторный аудит после 143–157](reports/penek-audit-2026-12-14.md) | [Замеры](reports/penek-audit-2026-12-14-measurements.csv) · [Архив опытов](reports/penek-audit-2026-12-14.zip) | [158–170](../roadmap.md#задачи-по-повторному-аудиту-пенька) |
| 13 декабря 2026 | [Почему Пенёк теряет нить разговора](reports/penek-audit-2026-12-13.md) · [Версия HTML](reports/penek-audit-2026-12-13.html) | [Замеры](reports/penek-audit-2026-12-13-measurements.csv) · [Архив опытов](reports/penek-audit-2026-12-13.zip) | [140–157](../roadmap.md#задачи-по-итогам-исследования-пенька) |

Дополнение к первому отчёту охватывает [структуру кода и правила ESLint](reports/penek-code-quality-2026-12-13.md). Сохранены [исходные срабатывания](reports/penek-eslint-2026-12-13.csv), [решения по каждому из них](reports/150-eslint-disposition.csv) и [итоговые проверки](reports/151-eslint-rules.md).

## Проверки после исправлений

14 декабря 2026 года · [Почему Пенёк переспросил имя исполнителя, которого сам назвал](reports/penek-reply-recovery-2026-12-14.md) · [Архив 20 прогонов](reports/penek-reply-recovery-2026-12-14.zip) · [Сравнение трёх окон, 32 прогона](reports/penek-context-windows-2026-12-14.zip)

| Задачи | Что проверяли | Материалы |
| --- | --- | --- |
| [171](../tasks/completed/171-chat-membership-answers.md) | [Обращение по имени и вопросы о составе](reports/penek-participant-changes-171-2026-12-14.md) | [Архив проверок](reports/penek-participant-changes-171-2026-12-14.zip) |
| [172](../tasks/completed/172-reply-after-tool-overflow.md) | [Как Пенёк восстанавливает разговор об исполнителе](reports/penek-reply-recovery-172-2026-12-14.md) | [Проверки трёх окон и расход провайдера](reports/penek-reply-recovery-172-2026-12-14.zip) |
| 128–134 | [Повторные проверки, включая поиск картинок и память обсуждений](reports/128-134-recheck-2026-12-14.md) | [Архив](reports/128-134-recheck-2026-12-14.zip) |
| 140 | [Забывание темы по просьбе](../impl-plans/completed/140-explicit-topic-forgetting.md#результаты-проверки) | [Архив](reports/penek-140-2026-12-13.zip) |
| 141 | [Групповые диалоги](reports/141-group-dialogues.md) | [Архив](reports/penek-141-2026-12-13.zip) |
| 142 | [Связи ответов и различение тёзок](reports/142-reply-context.md) | [Архив](reports/penek-142-2026-12-14.zip) |
| 143–157 | [Ответы Пенька](reports/143-154-penek-results.md) · [Личный мост](reports/155-private-bridge-timeout.md) · [Нагрузка на очередь](reports/156-busy-chat-capacity.md) · [Совместимость кабинета](reports/157-cabinet-compatibility.md) | [Общий архив](reports/penek-143-157-2026-12-14.zip) · [Запросы](reports/156-busy-chat-capacity.csv) · [Серии](reports/156-series.csv) |
| 158–170 | [Поведение Пенька после повторного аудита](reports/158-170-checks-2026-12-14.md) | [Архив](reports/158-170-checks-2026-12-14.zip) |

## Сквозной аудит VK

26 ноября 2026 года · [Отчёт](reports/vk-audit-2026-11-26.md) · [Тесты аудита](reports/vk-audit-2026-11-26.test.ts) · [Статусы находок](../roadmap.md#находки-сквозного-аудита-vk)
