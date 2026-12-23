# Версии инструкций, персонажей и приветствий

[Все разделы](index.md)

Программный интерфейс версий и переход со старого формата настроек. [Команды персонажей](participants.md#персонажи-f7) · [Локальные оценки](checks.md#локальные-оценки-f28)

## Версии промптов, персонажей и приветствий F1.7

Версии — буквальный неизменяемый текст с номером и UTC-временем. Общий каталог допускает `system_prompt`, `persona`, `greeting_template`; локальные версии и выбор беседы — только `persona` и `greeting_template`. Системный промпт и его выбор общие для приложения. F2.5 применяет точную выбранную общую системную версию; создание новой версии само по себе выбор не меняет. Индивидуального промпта в настройках беседы нет.

Настройки `VERSION_TEXT_MAX_LENGTH=32000` (Unicode code points) и `VERSION_MAX_PER_ENTITY=100` загружаются в `config.versioning`. Передайте их явно в `openStorage(path, { versioning: config.versioning })`; без options используются те же defaults. Хранилище не читает env. Превышение длины или числа версий даёт `StorageError` с кодом `limit_exceeded`, без обрезания или удаления истории. Пониженные лимиты не лишают чтения, выбора и отката прежних данных.

Пример для доверенной композиции приложения (синтетические тексты):

```ts
import { openStorage } from '../storage/index.js';
import { catalogAdministration } from '../storage/catalog-admin.js';
// config и lifecycle source передаёт приложение; источник не задаёт модель.
const storage = await openStorage('/absolute/path/to/new.sqlite', { versioning: config.versioning });
try {
  const catalog = catalogAdministration(storage);
  const system = await catalog.append({
    kind: 'system_prompt', key: 'synthetic-base', text: 'Синтетический текст',
    expectedHead: null, createdAt: Date.now(),
  });
  if (system.status === 'created' && system.value.ref.area === 'global') {
    await catalog.selectSystemPrompt(system.value.ref, null);
  }
  // scope выдан сервисом жизненного цикла для действующего подключения.
  const persona = await storage.versions.append(scope, {
    kind: 'persona', key: 'synthetic-persona', text: 'Синтетическое описание',
    expectedHead: null, createdAt: Date.now(),
  });
  if (persona.status === 'created') {
    await storage.versions.select(scope, 'persona', persona.value.ref, null);
  }
  const selected = await storage.versions.selected(scope, 'persona');
  const prompt = await storage.versions.systemPrompt(scope);
  void selected; void prompt;
} finally { await storage.close(); }
```

`append` создаёт версию, сохраняя прежний выбор. `expectedHead` — ожидаемый последний номер либо `null` для новой сущности; устаревшее ожидание возвращает `conflict`. `get(scope, ref)` читает точную доступную версию либо `null`. `selected` и `systemPrompt` возвращают согласованный снимок ссылки, текста и времени либо `null`, без выбора последней версии по умолчанию. Результат чтения не меняется после смены выбора.

`select(scope, kind, ref, expected)` проверяет ожидаемую прежнюю ссылку и существование цели; возвращает `selected`, `conflict` или `not_found`. Откат — выбор точной старой версии, сброс — `reset(scope, kind, expected)`. Системный выбор меняют только методы отдельного каталога `selectSystemPrompt`/`resetSystemPrompt`; у Storage таких полномочий нет. История не перезаписывается. Пользовательские тексты остаются недоверенными независимо от номера версии.

Инфраструктурный фасад не выдаётся модели и не аутентифицирует человека. Команды, инструменты и сборщик контекста не должны импортировать его напрямую или через посредников. [Проверка границ каталога](../../scripts/check-catalog-boundary.mjs) учитывает реэкспорты и динамические загрузки. При переносе модулей обновите проверяемые пути. Отдельная команда — `npm run check:catalog`.

Все запросные операции требуют действующую `ConnectionScope`. Локальная ссылка содержит поколение; старое подключение не получает новые данные. Очистка беседы удаляет локальную историю и выборы, сохраняя общие версии, общий системный выбор и другие чаты; ошибка откатывает весь набор. Удаления отдельной версии и автоматического освобождения квоты нет: безвозвратное удаление локальной версии остаётся вопросом вехи 7.

Первую версию общей инструкции задают [при запуске](development.md#запуск-с-исходным-промптом). Выбор персонажа и приветствие настраиваются [для конкретной беседы](participants.md#персонажи-f7). [Правила персонажей](../specs/personas.md)

## Удаление устаревшего промпта F2.10

Миграция 11 удаляет chats.system_prompt. Миграции 1–10 и их контрольные суммы сохранены. Старый индивидуальный текст удаляется без переноса; прочие настройки, сообщения/FTS, версии, права и задания сохраняются. Старое поле systemPrompt запрещено и при null/undefined; смешанный patch не применяется частично. Действующие операции чтения общего системного промпта не изменены.

Проверены новая и обновлённая схемы, откат миграции, восстановленное задание очереди и отсутствие fallback без общей версии. npm run build, 743 обычных теста и 4 нагрузочных проходят; review без замечаний. [Задача и результаты](../tasks/completed/016-remove-legacy-chat-prompt.md).
