# Клиент модели и выполнение запросов

[Все разделы](index.md)

Работа провайдера и обработка вызовов инструментов. [Настройки модели](development.md#запуск-приложения) · [Лимиты](limits.md#параллелизм-и-пауза-модели-f91)

## Клиент OpenCode Go F2.1

[Модуль llm](../../src/llm/index.ts) реализует один запрос модели без подключения к боту и без чтения хранилища. Импорт и создание не вызывают сеть. Новых зависимостей и переменных окружения нет; конфигурация llm по-прежнему содержит provider, apiKey и model.

Пример для доверенной сборки приложения (сам вызов complete обращается к провайдеру; автоматические тесты всегда подменяют fetch):

```ts
import { createLlmClient, createLlmSessionId } from './src/llm/index.js';

const client = createLlmClient(config.llm, {
  timeoutMs: 60_000,
  maxResponseBytes: 1_048_576,
});
// secret — отдельный постоянный секрет установки, scope проверяет харнес.
const sessionId = createLlmSessionId(secret)(scope);
const result = await client.complete({
  system: 'Подготовленные системные инструкции',
  messages: [{ role: 'user', text: 'Привет' }],
  maxOutputTokens: 128,
  sessionId,
  signal: abortController.signal,
});
```

Сессия — HMAC от беседы и поколения подключения; сырой chatId в заголовок не передаётся, соответствия не сохраняются. Один и тот же секрет нужен после перезапуска; точка входа получает его из `LLM_SESSION_SECRET`. Смена секрета меняет сессии. Это не анонимизация текста запроса.

Исходы различимы по kind: complete, incomplete, refused, empty, tool_calls, error. Аргументы вызовов — непрозрачные строки, даже если это неверный JSON; клиент ничего не исполняет. Описания tools и история assistant/tool передаются по [контракту](../specs/architecture.md#клиент-модели-f21); execute и полномочия провайдеру не передаются. Usage.input/output — числа или null при отсутствии корректных данных. Ошибки содержат фиксированные code/message. Для HTTP 429 дополнительно возможен `retryAt` в UTC unix ms из корректного `Retry-After`. Клиент передаёт только эти поля и сохраняет детали провайдера внутри транспорта.

Одна попытка, без повторов, redirect и fallback. Timeout охватывает также чтение тела; отмена и лимит байтов прекращают ожидание, ресурсы освобождаются. Для подмены передайте options.fetch с сигнатурой (url, init) => Promise<Response>; примеры — [тесты клиента](../../tests/llm-client.test.ts) и [инструментов](../../tests/llm-tools.test.ts). npm test не вызывает реальную модель.

F3.5 подтвердила текстовый диалог на `deepseek-v4.1-flash` через Go для тестового аккаунта. В F2.9 прошли две синтетические инструментальные цепочки с действующим клиентом, включая рабочий контекст и законченный русский ответ. Владелец подтвердил применимость условий Go для проекта. Зависимость F2.9 перед F5.6 закрыта. Extra Usage может расходовать баланс сверх подписки. Перед передачей реальных текстов владелец согласует провайдера и формулировки раскрытия в согласии и сообщении добавления. [Фактическая приёмка F3.5](../tasks/completed/024-vk-manual-acceptance.md#текущая-приёмка) · [Натурная проверка F2.9](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/research/go-model-validation.md#натурная-проверка-2026-11-23)

## Текстовый агентный цикл F2.2

[createAgentLoop](../../src/core/agent-loop/service.ts) получает нейтральный LlmClient и возвращает run(input). F2.2 завершена после валидации провайдера в F2.9. Текстовый цикл получает подготовленный запрос и выполняет один логический шаг. Пример ниже использует подмену клиента.

Пример с подменой без сети:

```ts
import { createAgentLoop } from './src/core/index.js';

const loop = createAgentLoop({
  async complete() {
    return { kind: 'complete', text: 'Привет!', usage: { input: 0, output: 0 } };
  },
});
const result = await loop.run({
  system: '',
  messages: [{ role: 'user', text: 'Привет' }],
  maxOutputTokens: 128,
  sessionId: 'synthetic-session',
});
```

Defaults фабрики: maxSteps = 6, maxAttemptsPerStep = 2, timeoutMs = 120000, retryDelayMs = 1000, retryServerErrors = true. В примере без инструментов есть один логический шаг. Повтор при ошибке server увеличивает только число попыток. У принятой Пеньком просьбы [нет общего предела числа порций](../specs/agent-loop.md#восстановление-ответа). Rate_limit возвращается сразу отдельным исходом, остальные ошибки автоматически не повторяются. Паузы входят в общий срок; отмена и deadline останавливают ожидание и новые попытки. Уже обработанный запрос отменой не откатывается и может быть оплачен.

Различайте kind: complete (text), incomplete (partialText), refused, empty, rate_limit, llm_wait_timeout, llm_provider_paused, tools_not_supported, cancelled, deadline_exceeded, attempt_limit и error. Только complete содержит законченный текст. В summary доступны steps, attempts, attemptsPerStep, durationMs и usage.input/output с knownTokens/unknownAttempts/overflowed; частичная известная сумма не равна полному расходу. Ошибки не содержат произвольного message/stack/cause клиента; цикл не логирует запросы и ответы.

Опции задаёт доверенная сборка; выбор политики в проде принадлежит владельцу бота, точка входа передаёт утверждённые настройки цикла. Вход и конфигурация фиксируются, параллельные запуски изолированы, инструментальный ввод отклоняется. Подмены и тесты — [исходы](../../tests/agent-loop-outcomes.test.ts), [повторы](../../tests/agent-loop-retries.test.ts), [отмена и ресурсы](../../tests/agent-loop-resources.test.ts). npm run build и npm test выполняются без настоящих ключей и сети.

Задача 012 принята 2026-11-23 после финального ревью и локальных проверок. За согласованную таблицу реакций отвечает роутер F2.4, а исполнение инструментов относится к F5.6. [Приёмка 012](../tasks/completed/012-agent-loop.md#окончательная-приёмка) · [Таблица реакций](../specs/agent-loop.md#публикация-исхода-и-молчание)
