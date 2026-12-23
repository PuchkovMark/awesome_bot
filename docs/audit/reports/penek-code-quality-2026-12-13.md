# Структура кабинета и пробная проверка ESLint

> Снимок на 13 декабря сохранён. После переноса в задаче 148 ссылки ведут к текущим модулям. [Обновлённые проверки](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/151-eslint-rules.md).

13 декабря 2026 года · Дополнение к [разделу 8 исследования Пенька](penek-audit-2026-12-13.md#8-читаемость-границы-и-два-локальных-упрощения) · [124 срабатывания с файлами и строками](penek-eslint-2026-12-13.csv) · [Задачи для обсуждения](../../roadmap.md#задачи-по-итогам-исследования-пенька)

## Где сейчас искать код кабинета

В [web/src](../../../web/src/) на одном уровне лежат **18 файлов TSX и 7 файлов TS**. Вложенный каталог есть только у шрифтов. Соседство файлов само по себе не ломает работу. Проблема видна на конкретных переходах между экранами.

| Что ищем | Где нашли | Почему мешает |
| --- | --- | --- |
| «Мои беседы» | [Cabinet.tsx](../../../web/src/app/Cabinet.tsx#L1) импортирует `LocalChats` из [ChatParticipants.tsx](../../../web/src/chats/LocalChats.tsx#L30) | За входом в список приходится идти в отчёт об участниках. В том же файле из 734 строк есть запросы, управление периодом, размеры, графики и собственно отчёт |
| Команда для бюджета или переподключения | [ChatBudget.tsx](../../../web/src/chats/settings/ChatBudget.tsx#L10) и [ChatReconnection.tsx](../../../web/src/chats/settings/ChatReconnection.tsx#L14) получают `useChatCommand` из [ChatSettings.tsx](../../../web/src/chats/settings/useChatCommand.ts) | Два равноправных экрана зависят от третьего ради его вспомогательной функции |
| Где менять отчёт о токенах | [ChatReports.tsx](../../../web/src/reports/tokens/TokenTable.tsx#L30), 576 строк | Таблицы токенов, активности, охват периода и график истории меняются по разным причинам |
| Состояние соединения и обновление данных | [cabinet-live.tsx](../../../web/src/shared/live/LiveChanges.ts#L8) | В одном файле контекст, подписка, загрузка, обновление и визуальный статус. Используют и список, и детали, и отчёты |

**Критерий удачного разделения.** Экран «Мои беседы» можно найти по названию, а компоненты отчётов не управляют навигацией всего кабинета. Общие части не импортируют экраны. Местный хук остаётся рядом со своим разделом, пока он нужен только ему. В корне видны входы и ресурсы приложения. Конкретные имена будущих каталогов не закреплены.

При проверке перемещений важны пути [index.html](../../../web/index.html) → [boot.ts](../../../web/src/boot.ts) → [main.tsx](../../../web/src/main.tsx), отложенная загрузка [панели подключения](../../../web/src/vk/hosted-mini.ts#L7), [таблицы и графика](../../../web/src/reports/participants/ChatParticipants.tsx#L47), а также [тесты клиента](../../../web/tests/). Навигация используется и в [api.ts](../../../web/src/shared/api.ts#L1). Клиент `web/src` и сервер `src/web` имеют разные обязанности, их связывают контракты `src/contracts`.

В серверной части прямых импортов адаптера VK из ядра и инструментов при аудите не найдено. Две узкие области с независимыми проверками — отбор материалов для финального запроса модели и последствия получения квитанции. Разделение каждой описано в [разделе 8](penek-audit-2026-12-13.md#два-предлагаемых-переноса). Из `queue-store.ts` опасно по отдельности выносить проверку дубликата и запись входа. В `service.ts` важно сохранить единый порядок запуска и остановки.

## Пример дерева для обсуждения

Так могла бы выглядеть навигация по исходникам [кабинета](../../tasks/completed/148-cabinet-frontend-structure.md). В примере показаны и существующие имена, и части, которые сейчас находятся внутри других файлов. Переносов в рабочем коде не было.

```text
web/src/
  boot.ts  main.tsx  entry.css  style.css  fonts/
  app/
    Cabinet.tsx
  chats/
    ChatList.tsx  LocalChats.tsx  ChatDetails.tsx
    settings/
      ChatSettings.tsx  ChatBudget.tsx  ChatReconnection.tsx  useChatCommand.ts
  reports/
    ChatReports.tsx  ReportControls.tsx  HistoryChart.tsx
    participants/
      ChatParticipants.tsx  useReport.ts
      MemberActivityTable.tsx  MemberMovementChart.tsx  MessageHistoryChart.tsx
    activity/
      ActivityTable.tsx
    tokens/
      TokenTable.tsx  SplitTokens.tsx
  vk/
    hosted-mini.ts  ConnectionPanel.tsx
  shared/
    api.ts  local-route.ts  media-labels.ts
    live/
      useCabinetWatch.ts  useLiveRead.ts  LiveChanges.ts  LiveStatus.tsx
    ui/
      CoverageNotice.tsx  LiveValue.tsx
    theme/
      theme.ts  appearance.ts  ThemeToggle.tsx
```

Здесь `LocalChats` отвечает за выбор своей беседы и нужного отчёта. Обе точки входа, `LocalChats` и `ChatDetails`, могут показывать один и тот же отчёт. Сегодня `ChatParticipants.tsx` импортирует `ChatReports` именно для экрана `LocalChats`. После разделения у отчёта об участниках нет этой причины зависеть от соседнего отчёта. Хук `useChatCommand` нужен трём частям настроек, поэтому в этом примере он остаётся внутри `chats/settings`.

## Как измеряли

Рабочая копия на `8db545c2` с незакоммиченными материалами исследования. Node.js 26.13.1, npm 11.20.0, ESLint 10.15.0, `@eslint/js` 10.0.1, `typescript-eslint` 8.73.0, TypeScript 6.0.3, Vitest 5.1.1. Команда `npm run lint` завершилась с кодом 0. В [текущей конфигурации](../../../eslint.config.mjs) уже есть базовые проверки, включая `@typescript-eslint/no-unused-vars`, `no-async-promise-executor` и собственный запрет платформенных импортов. Проверки типов для дополнительных правил подключались только в памяти. Зависимости, конфигурация и исходный код оставлены без изменений.

Для повтора поверх конфигурации проекта использован установленный ESLint с `overrideConfig` и `languageOptions.parserOptions.projectService = true`. `tsconfigRootDir` — корень репозитория. Одинаковые шаблоны для правил и `lintFiles` — `src/**/*.ts`, `web/src/**/*.{ts,tsx}`, `web/tests/**/*.tsx`, `tests/**/*.ts`, `scripts/**/*.mjs`. Итого 896 файлов, в том числе 508 серверных, 25 клиентских, 357 тестовых и 6 скриптов. Корневые конфигурации и `ops` в эту пробу не входили. Автоисправление выключено. В таблице число сообщений, несколько из них могут относиться к одной функции.

| Правило и параметры строгой пробы | src | web/src | Тесты | scripts |
| --- | ---: | ---: | ---: | ---: |
| `@typescript-eslint/no-unused-vars`, `args: all`, `caughtErrors: all`, `argsIgnorePattern: ^_`, `reportUsedIgnorePattern: true` | 3 | 0 | 12 | 0 |
| `@typescript-eslint/no-floating-promises`, `ignoreVoid: false` | 9 | 22 | 22 | 0 |
| `@typescript-eslint/no-misused-promises` | 7 | 2 | 2 | 0 |
| `@typescript-eslint/await-thenable` | 0 | 0 | 4 | 0 |
| `@typescript-eslint/return-await`, `in-try-catch` | 2 | 0 | 1 | 0 |
| `no-promise-executor-return` | 3 | 0 | 35 | 0 |
| **Всего в CSV** | **24** | **24** | **76** | **0** |

### Что означает разница между прогонами

- **Параметры.** С `args: all` и `caughtErrors: all` без специального отношения к `_` получилось 41 сообщение в `src`, 15 в `web/src` и 75 в тестах. В строгой пробе с оговоркой про `_` остались три неиспользуемых параметра `connection` в [chat-control-store.ts](../../../src/storage/chat-control-store.ts#L234), [context-state-reader.ts](../../../src/storage/context-state-reader.ts#L6), [trace-store.ts](../../../src/storage/trace-store.ts#L103). Они стоят перед используемыми параметрами. В тестах все 12 сообщений обратные — имя со знаком `_` фактически читается. Для каждого случая важно проверить договорённость о сигнатуре.
- **Promise.** При стандартном допуске `void` у `no-floating-promises` было 0 сообщений в серверном и клиентском коде и 14 в тестах. Более строгая проба дала 31 место для чтения в приложении и 22 в тестах. `void` сам по себе не обрабатывает отказ. При этом [загрузка кабинета](../../../web/src/app/Cabinet.tsx#L79) уже использует [внутреннюю обработку ошибки](../../../web/src/shared/api.ts#L178). У каждой такой операции стоит проверить, что увидит пользователь при сбое.
- **Обработчики.** Два срабатывания `no-misused-promises` в кабинете — кнопки [выхода](../../../web/src/app/Cabinet.tsx#L147) и [входа](../../../web/src/app/Cabinet.tsx#L184). Это одна [функция с try/catch/finally](../../../web/src/app/Cabinet.tsx#L89). Аналогично на сервере пара [подписки и отписки](../../../src/app/bot-service.ts#L200) относится к одной функции. Считать каждое место отдельной потерей ошибки было бы неверно.
- **Граница обработки ошибки.** Для `return-await` требуют проверки [оператор владельца](../../../src/app/owner-operator.ts#L117) и [сверка доставки](../../../src/channels/vk/outbound.ts#L358). Отклонение возвращённого Promise может миновать окружающий `catch`. При этом [lookupConfirmed](../../../src/channels/vk/outbound.ts#L190) уже обрабатывает ряд ошибок сам.
- **Шумные правила.** В разведочном прогоне `no-await-in-loop` отметил 176 мест в `src`, 2 в `web/src`, 406 в тестах и 9 в скриптах. `@typescript-eslint/require-await` отметил 121 место в `src` и 665 в тестах. Проекту нужны последовательность реплик, повтор после задержки и асинхронные тестовые двойники. Автоматическая замена на параллельные вызовы может изменить поведение. Эти два правила не входят в CSV.

### Как разобрать предложенный набор

| Для обсуждения | Назначение |
| --- | --- |
| [149](../../tasks/completed/149-eslint-unused-and-imports.md) · `@eslint/js`, `typescript-eslint`, `eslint-plugin-import-x`, `globals`, `eslint-config-prettier` | Неиспользуемый код, корректные импорты, различия Node.js и браузера, согласованность с форматированием |
| [149](../../tasks/completed/149-eslint-unused-and-imports.md) · `eslint-plugin-jest` из примера | В проекте запускается Vitest. Предпочтительны проверки под фактический раннер, например запрет случайного `.only`. Кандидат для сравнения — `@vitest/eslint-plugin` |
| [150](../../tasks/completed/150-eslint-async-promises.md) · `typescript-eslint` и `eslint-plugin-promise` | Потеря отказа, неверный тип обработчика, нарушение ожидания. Повторяющиеся диагностики стоит исключить |
| [151](../../tasks/completed/151-eslint-code-quality.md) · `eslint-plugin-sonarjs`, `eslint-plugin-unicorn`, `eslint-plugin-security` | Дублирование веток, подозрительные конструкции и точки ручной проверки. Выбирать блокирующие правила по подтверждённым примерам |

Из перечисленных в примере пакетов в пробе использованы только уже подключённые `@eslint/js` и `typescript-eslint`. Совместимость и полезность дополнительных плагинов на этом проекте пока не проверены. Числа относятся только к указанным правилам.
