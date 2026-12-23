# Стиль TypeScript

После `npm ci` запустите `npm run format`, чтобы применить формат, или `npm run format:check`, чтобы проверить его. Штатная сборка запускает `format:check`. Обе команды используют одну закреплённую версию Prettier и охватывают код в `src`, `backend`, `tests`, `scripts`, `web` и корневые конфигурации ESLint и Vitest. В кабинете форматируются также TSX и CSS. Нумерованные миграции исключены. Prettier использует отступ в два пробела, одинарные кавычки и ориентир в 100 знаков на строку.

Для отдельного модуля и его теста укажите пути явно.

```bash
npm exec -- prettier --no-editorconfig --write src/config tests/config.test.ts
npm exec -- prettier --no-editorconfig --check src/config tests/config.test.ts
```

- Давайте локальным переменным имена по смыслу. `currentJournalId` указывает на запись журнала, `replyPlatformMessageId` — на ID сообщения платформы. Сохраняйте имена полей существующих контрактов при передаче значений.
- Добавляйте единицы к числовым величинам, например `preparationTimeoutMs`, `replyTextCodePoints` и `inputBudgetTokens`.
- После асинхронного чтения сразу проверяйте актуальность работы, если результат зависит от поколения подключения, дедлайна или отмены. Затем проверяйте сам результат и переходите к следующему действию.
- В комментариях фиксируйте причины и ограничения, которые трудно восстановить из кода. Например, неиспользованный резерв окружения не увеличивает окно истории. В типовых тестах ставьте `@ts-expect-error` непосредственно перед выражением, на котором TypeScript должен сообщить об ошибке.
- Относительные импорты локальных модулей TypeScript записывайте без расширения, например `import type { Storage } from '../storage/index';`. В исполняемых напрямую файлах MJS и путях к собранным файлам сохраняйте расширения, которые ожидает Node.js.

До правки сборщика контекста чтение цитаты и проверка отмены стояли в одной строке. В вызове рядом передавались идентификаторы из разных источников.

```ts
const source=await options.messages.reply(w.scope,current.replyToMessageId,current.id,c.replyTextCodePoints);if(!valid())return {kind:'cancelled'};
```

Имена аргументов и отдельная проверка показывают, что цитату ищут по платформенному ID, ограничивают текущей записью журнала и используют только при актуальной работе.

```ts
const currentJournalId = currentMessage.id;
const replyPlatformMessageId = currentMessage.replyToMessageId;
if (replyPlatformMessageId) {
  const quotedMessage = await options.messages.reply(
    scope,
    replyPlatformMessageId,
    currentJournalId,
    config.replyTextCodePoints,
  );
  if (!isWorkCurrent()) return { kind: 'cancelled' };

  if (quotedMessage && quotedMessage.id !== currentJournalId) {
    replyJournalId = quotedMessage.id;
    reply = { message: quotedMessage, truncated: quotedMessage.truncated };
  }
}
```

## Где искать экран кабинета

В web/src точка входа загружает оболочку app. Локальные беседы и настройки относятся к chats и chats/settings. Отчёты располагаются в reports с каталогами participants, activity и tokens. В vk находится интеграция с платформой. Общие элементы, тема и подписки живут в shared/ui, shared/theme и shared/live. Общий слой не импортирует экраны. Для нового отчёта оставляйте преобразования данных рядом с экраном, выносите в shared только реально общую часть. Клиент получает данные через API.

## Проверки имён, импортов и асинхронного кода

- ESLint различает проекты TypeScript сервера и клиента, среды Node.js, браузера и Vitest. Удаляйте неиспользуемые зависимости и дубли импортов. Позиционный параметр обязательной сигнатуры, который намеренно не читается, начинается с подчёркивания. Используемые параметры пишутся без такого префикса.
- Важный Promise возвращайте вызывающему коду или дожидайтесь результата. Внутри try, где отклонение должен обработать этот catch, нужен return await. В синхронном обработчике события назначьте владельца ошибки и завершения. Один void не обрабатывает отказ. Исполнитель Promise не возвращает значение, для единственного события предпочтителен штатный механизм ожидания с обработкой отмены.
- Обязательны проверки плавающих Promise, неправильной передачи асинхронных функций, ожидания значений, повторного разрешения, одинаковых ветвей, некорректных параметров fetch, дублирующих условий, передачи parseInt напрямую в map и сфокусированных тестов Vitest. Расширенные пробы security, sonarjs и unicorn оцениваются на контрольных случаях перед включением. [Измерения и исключения](https://github.com/PuchkovMark/awesome_bot/blob/92cfeb9a2805212ebd7a0abcda35366c17aae647/docs/reviews/151-eslint-rules.md) · [Действующие правила](../eslint.config.mjs)
