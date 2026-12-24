# Аудиты Пенька и VK

В [prompts](prompts/) лежат задания для повторного аудита. В [reports](reports/) собраны отчёты аудитов, исходные измерения и архивы опытов. Проверки по задачам находятся в [отчётах ревью](../reviews/README.md).

## Изоляция приложений

[Архитектура проекта](../architecture.md) · [Личка владельца](../architecture.md#личка-владельца-в-vk) · [Промпт аудита архитектуры](prompts/container-isolation-audit-prompt.md)

Проверка охватывает задачи 178–183. Оценивай обязательства проверяемого выпуска отдельно от перехода на четыре контейнера.

23–24 декабря 2026 · [Локальная проверка исправлений №247](reports/247-penek-notices-and-audit.md) · [Сверка 54 критериев](reports/247-penek-notices-and-audit/) · [Ревью](../reviews/247-penek-notices-and-audit.md). Для приёмки образов и сетей нужен отдельный узел.

23 декабря 2026 · [Аудит четырёх сервисов на `e0aa55c2`](reports/container-isolation-2026-12-23.md) · [Опыты и счётчики](reports/container-isolation-2026-12-23/) · [Ревью кода и интерфейса](../reviews/178-183-container-isolation-2026-12-23.md). Проверена личка при восстановлении тестовой БД. Найдены два сбоя переноса и лишние пути в контексте сборки. Проверка сети на выделенном узле остаётся открытой.

15 декабря 2026 · [Аудит после переключения VK](reports/container-isolation-2026-12-15.md) · [Протокол и измерения](reports/container-isolation-2026-12-15/). Работают четыре контейнера. Личка без Пенька проверена на стенде. После перезапуска там терялся временный сетевой фильтр. Описаны рабочий перезапуск и отдельный опыт со сборкой из закрытой копии.

14 декабря 2026 · [Повторный аудит архитектуры на `23cbe4e5`](reports/container-isolation-2026-12-14-23cbe4e5.md) · [Протокол, счётчики и сценарии](reports/container-isolation-2026-12-14-23cbe4e5/). На стенде проверены четыре роли с отдельным шлюзом. В рабочей установке приём VK остался у `bot`.

14 декабря 2026 · [Аудит изоляции Пенька, OpenClaw и кабинета](reports/container-isolation-2026-12-14.md) · [Сценарии проверки VK, документов, отказов и восстановления](reports/container-isolation-2026-12-14/)

14 декабря 2026 · Проверки после выделения шлюза — [резервирование](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/181-bot-internal-backup.md), [единый запуск](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/182-single-command-deployment.md), [личка и повторы](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/183-vk-gateway.md). При повторном аудите отдельно сверяйте ревизию работающих контейнеров.

## Поведение Пенька

[Промпт аудита Пенька](prompts/penek-audit-prompt.md) · [Предварительный опыт с местом и временем встречи](reports/penek-meeting-probe.md) · [Исследование инструментов, задача 139](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/research/139-harness-tools.md)

| Дата | Отчёт | Материалы | Задачи по итогам |
| --- | --- | --- | --- |
| 14 декабря 2026 | [Повторный аудит после 143–157](reports/penek-audit-2026-12-14.md) | [Замеры](reports/penek-audit-2026-12-14-measurements.csv) · [Архив опытов](reports/penek-audit-2026-12-14.zip) | [158–170](../roadmap.md#задачи-по-повторному-аудиту-пенька) |
| 13 декабря 2026 | [Почему Пенёк теряет нить разговора](reports/penek-audit-2026-12-13.md) · [Версия HTML](reports/penek-audit-2026-12-13.html) | [Замеры](reports/penek-audit-2026-12-13-measurements.csv) · [Архив опытов](reports/penek-audit-2026-12-13.zip) | [140–157](../roadmap.md#задачи-по-итогам-исследования-пенька) |

Дополнение к первому отчёту охватывает [структуру кода и правила ESLint](reports/penek-code-quality-2026-12-13.md). Сохранены [исходные срабатывания](reports/penek-eslint-2026-12-13.csv), [решения по каждому из них](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/materials/150-eslint-disposition.csv) и [итоговые проверки](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/151-eslint-rules.md).

## Разбор обращения об исполнителе

14 декабря 2026 года · [Почему Пенёк переспросил имя исполнителя, которого сам назвал](reports/penek-reply-recovery-2026-12-14.md) · [Архив 20 прогонов](reports/penek-reply-recovery-2026-12-14.zip) · [Сравнение трёх окон, 32 прогона](reports/penek-context-windows-2026-12-14.zip)

[Ревью исправления по задаче 172](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/penek-reply-recovery-172-2026-12-14.md) · [Все отчёты ревью](../reviews/README.md)

## Сквозной аудит VK

26 ноября 2026 года · [Отчёт](reports/vk-audit-2026-11-26.md) · [Тесты аудита](reports/vk-audit-2026-11-26.test.ts.txt) · [Статусы находок](../roadmap.md#находки-сквозного-аудита-vk)
