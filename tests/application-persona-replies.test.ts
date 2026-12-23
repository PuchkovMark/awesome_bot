import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';
import { createPersonaReplies } from '../src/app/persona-reply';
import type { WordingMeasurement } from '../src/contracts/persona-reply';
import { starterPersonas } from '../src/core/personas/catalog';
import { createLlmSessionId } from '../src/llm/session';
import type { LlmRequest, LlmClient } from '../src/llm/types';
import { prepareRequest } from '../src/llm/validation';
import { installStarterPersonas } from '../src/storage/catalog-admin';
import { openStorage } from '../src/storage/index';
import { safeEvent } from '../src/logger/sanitize';
import { pruneTokenBudget, tokenBudgetStore } from '../src/storage/token-budget-store';
import { answer, fixture, peer, until } from './helpers/application-response-fixture';
import { remindersFixture } from './helpers/application-reminders-fixture';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

const ref = (key: string) => ({ area: 'global', kind: 'persona', key, version: 1 }) as const;
function model(request: LlmRequest) {
  expect(request.tools).toBeUndefined();
  expect(request.messages).toHaveLength(1);
  prepareRequest(request, 'deepseek-v4.1-flash');
  const data = JSON.parse(request.messages[0]!.text!);
  return { ...answer, text: 'На связи ' + data.persona.name + '!\n{{data}}' };
}

test('ответ основной модели доходит как есть, /помощь в группе и личке получает ровно одну формулировку', async () => {
  const complete = vi.fn(async (request: LlmRequest) => model(request));
  const app = await fixture({ personaClient: { complete } });
  try {
    // При подключении беседы уже сформулированы и доставлены условия.
    expect(complete).toHaveBeenCalledOnce();
    complete.mockClear();
    app.submit('Привет', 41, undefined, 41);
    await until(() => expect(app.sends.map((s) => s.text)).toContain(answer.text));
    expect(complete).not.toHaveBeenCalled();
    await until(() => {
      const payload = app.db
        .prepare("SELECT payload FROM response_traces WHERE chat_id='vk:41'")
        .pluck()
        .get() as string;
      expect(JSON.parse(payload).diagnostics).toMatchObject({
        waitMs: expect.any(Number),
        modelMs: expect.any(Number),
        wordingMs: 0,
        deliveryMs: expect.any(Number),
      });
    });
    for (const destination of [peer, 41]) {
      app.submit('/помощь', 41, undefined, destination);
      await until(() =>
        expect(app.sends.filter((s) => s.peer_id === destination).at(-1)?.text).toContain(
          'На связи Макс!\nДоступные команды',
        ),
      );
    }
    expect(complete).toHaveBeenCalledTimes(2);
    expect(app.complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]![0].sessionId).not.toBe(complete.mock.calls[1]![0].sessionId);
    expect(
      app.db
        .prepare(
          "SELECT count(*) FROM token_budget_attempts WHERE attempt_key LIKE 'wording:%' AND input_tokens=1 AND output_tokens=1",
        )
        .pluck()
        .get(),
    ).toBe(3);
  } finally {
    await app.close();
  }
});

test('при недоступной модели у команды только одно техническое уведомление и нет повторного вызова', async () => {
  const complete = vi.fn<LlmClient['complete']>(async (request) => model(request));
  const app = await fixture({ personaClient: { complete } });
  try {
    complete
      .mockClear()
      .mockResolvedValue({ kind: 'error', code: 'network', message: 'закрытый адрес' });
    app.submit('/помощь', 41);
    await until(() =>
      expect(app.sends.filter((s) => s.peer_id === peer).map((s) => s.text)).toEqual([
        'Модель сейчас недоступна. Не удалось сформулировать ответ.',
      ]),
    );
    expect(complete).toHaveBeenCalledOnce();
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('во всех встроенных карточках адресат определяет стиль, смена роли отзывает старый текст', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const signal = new AbortController();
  const complete = vi.fn(async (request: LlmRequest) => model(request));
  const formulate = createPersonaReplies({
    storage,
    signal: signal.signal,
    group: (id) => id !== 'vk:41',
    sessionId: createLlmSessionId('synthetic'),
    client: { complete },
  });
  try {
    installStarterPersonas(storage, 100);
    for (const [index, card] of starterPersonas.entries()) {
      const scope = scopeFor(storage, index === 0 ? 'vk:41' : 'vk:' + (peer + index));
      const version = ref(card.id);
      await storage.versions.select(scope, 'persona', version, null);
      const input = {
        kind: 'control',
        chatId: scope.chatId,
        text: 'Запрос /факты, время 20:00, сумма 24 100 ₽',
      } as const;
      const current = await formulate(input);
      expect(current).toMatchObject({
        origin: 'model',
        version,
        text: 'На связи ' + card.name + '!\n' + input.text,
      });
      const next = ref(card.id === 'max' ? 'alex' : 'max');
      await storage.versions.select(scope, 'persona', next, version);
      expect(current?.current()).toBe(false);
      expect(await formulate({ ...input, scope: { ...scope, chatId: 'vk:42' } })).toBeUndefined();
    }
    expect(complete).toHaveBeenCalledTimes(starterPersonas.length);
    expect(JSON.stringify(complete.mock.calls)).not.toContain('/факты');
    signal.abort();
    expect(
      await formulate({ kind: 'control', chatId: 'vk:41', text: 'Выключено' }),
    ).toBeUndefined();
  } finally {
    await storage.close();
    files.cleanup();
  }
});

test('повтор после перезапуска не тратит квоту, хранится только шаблон, истёкшие формулировки удаляются', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  const database = new Database(files.path);
  const complete = vi.fn(async (request: LlmRequest) => model(request));
  const events: WordingMeasurement[] = [];
  const build = () =>
    createPersonaReplies({
      storage,
      signal: new AbortController().signal,
      group: () => false,
      sessionId: createLlmSessionId('synthetic'),
      client: { complete },
      measure: (e) => events.push(e),
    });
  try {
    installStarterPersonas(storage, 100);
    const scope = scopeFor(storage, 'vk:41');
    const task = {
      chatId: scope.chatId,
      kind: 'reminder',
      text: 'Личная запись на 20:00',
      key: 'test',
    } as const;
    const compose = build();
    const [first, second] = await Promise.all([compose(task), compose(task)]);
    expect(first?.text).toBe('На связи Макс!\n' + task.text);
    expect(second?.text).toBe(first?.text);
    await storage.close();
    storage = await openStorage(files.path);
    const replay = build();
    expect((await replay({ ...task, reconcileOnly: true }))?.text).toBe(first?.text);
    expect(await replay({ ...task, text: 'Чужая запись', reconcileOnly: true })).toBeUndefined();
    expect(complete).toHaveBeenCalledOnce();
    expect(events.map((e) => e.outcome)).toEqual(['model', 'replay', 'replay', 'cancelled']);
    expect(JSON.stringify(events)).not.toContain('Личная');
    expect(safeEvent({ event: 'persona_reply', ...events[0], text: task.text })).toEqual({
      event: 'persona_reply',
      ...events[0],
    });
    expect(database.prepare('SELECT wording FROM persona_wordings').pluck().all()).toEqual([
      'На связи Макс!\n{{data}}',
    ]);
    pruneTokenBudget(database, Date.now() + 86400001);
    expect(await replay({ ...task, reconcileOnly: true })).toBeUndefined();
    expect(database.prepare('SELECT count(*) FROM persona_wordings').pluck().get()).toBe(0);
  } finally {
    database.close();
    await storage.close();
    files.cleanup();
  }
});

test('перед вызовом проверяются квоты и отмена, после него заново сверяется версия карточки', async () => {
  const files = storageFixture(),
    storage = await openStorage(files.path);
  const controller = new AbortController();
  const complete = vi.fn<LlmClient['complete']>(async (request) => model(request));
  const compose = createPersonaReplies({
    storage,
    signal: controller.signal,
    group: () => true,
    sessionId: createLlmSessionId('synthetic'),
    client: { complete },
  });
  try {
    installStarterPersonas(storage, 100);
    const scope = scopeFor(storage, 'vk:' + peer);
    const budget = tokenBudgetStore(storage);
    const task = {
      chatId: scope.chatId,
      kind: 'action',
      text: 'Встреча в 20:00',
      key: 'timed',
    } as const;
    budget.update(scope, true, { total: 0 }, Date.now());
    expect(await compose(task)).toMatchObject({
      origin: 'technical',
      text: expect.stringContaining('квоты'),
    });
    budget.update(scope, true, { total: null, initiative: 0 }, Date.now());
    expect(await compose({ ...task, initiative: true })).toMatchObject({ origin: 'technical' });
    expect(await compose({ ...task, current: () => false })).toBeUndefined();
    expect(complete).not.toHaveBeenCalled();
    complete.mockImplementationOnce(async (request) => {
      await storage.versions.select(scope, 'persona', ref('alex'), null);
      return model(request);
    });
    expect(await compose(task)).toBeUndefined();
    expect(await compose({ ...task, reconcileOnly: true })).toBeUndefined();
    expect((await compose(task))?.text).toBe('На связи Алекс!\n' + task.text);
    expect(complete).toHaveBeenCalledTimes(2);
  } finally {
    await storage.close();
    files.cleanup();
  }
});

test('просьба из беседы получает в личке карточку адресата, для напоминания проверяется новый выбор', async () => {
  const complete = vi.fn(async (request: LlmRequest) => model(request));
  const f = await remindersFixture(undefined, { complete });
  try {
    await f.storage.versions.select(f.scope, 'persona', ref('socrates'), null);
    const personal = scopeFor(f.storage, 'vk:41');
    await f.storage.versions.select(personal, 'persona', ref('alex'), null);
    complete.mockClear();
    f.send('[club314|Пенёк] /Напомни мне через 1 минуту зарезервировать билет', 41, peer);
    await until(() =>
      expect(f.sends.filter((s) => s.peer_id === 41).at(-1)?.text).toContain(
        'зарезервировать билет',
      ),
    );
    expect(f.sends.filter((s) => s.peer_id === 41).at(-1)?.text).toContain('На связи Алекс!');
    await f.storage.versions.select(personal, 'persona', ref('chipsik'), ref('alex'));
    f.at(f.origin + 60000);
    await until(() => expect(f.pending()[0]?.state).toBe('delivered'));
    const delivered = f.sends.filter((s) => s.peer_id === 41);
    expect(delivered.at(-1)?.text).toContain('На связи Чипсик!');
    expect(delivered.at(-1)?.text).toContain('зарезервировать билет');
    expect(delivered).toHaveLength(2);
    expect(JSON.stringify(complete.mock.calls)).not.toContain('зарезервировать билет');
    expect(f.sends.filter((s) => s.peer_id === peer).every((s) => !s.text.includes('билет'))).toBe(
      true,
    );
  } finally {
    await f.close();
  }
}, 30000);

test('с первого вызова справке доступен весь выход, списан только фактический расход', async () => {
  let ready = false;
  const complete = vi.fn(async (request: LlmRequest) => {
    if (!ready) return model(request);
    if (request.maxOutputTokens < 3650)
      return {
        kind: 'empty' as const,
        finishReason: 'length' as const,
        usage: { input: 510, output: request.maxOutputTokens },
      };
    return { ...model(request), usage: { input: 510, output: 3650, reasoningTokens: 3619 } };
  });
  const app = await fixture({
    personaClient: { complete },
    model: 'deepseek-v4.1-flash',
    modelContextTokens: 1_000_000,
  });
  try {
    complete.mockClear();
    ready = true;
    app.submit('/помощь', 41, undefined, 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('На связи Макс!'));
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]![0].maxOutputTokens).toBe(384_000);
    expect(
      app.db
        .prepare(
          "SELECT output_reserve,output_tokens FROM token_budget_attempts WHERE chat_id='vk:41' AND attempt_key LIKE 'wording:%'",
        )
        .get(),
    ).toMatchObject({ output_reserve: 384_000, output_tokens: 3650 });
  } finally {
    await app.close();
  }
}, 15000);

test('при малом остатке реплика использует всё свободное место и учитывает квоту инициатив', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const controller = new AbortController();
  const complete = vi.fn<LlmClient['complete']>(async (request) => ({
    ...model(request),
    usage: { input: 500, output: 40 },
  }));
  try {
    installStarterPersonas(storage, 100);
    const scope = scopeFor(storage, 'vk:' + peer);
    const now = Date.now();
    const budget = tokenBudgetStore(storage);
    budget.update(scope, true, { total: 1550, initiative: 550 }, now);
    const compose = createPersonaReplies({
      storage,
      signal: controller.signal,
      group: () => true,
      sessionId: createLlmSessionId('test'),
      client: { complete },
      replyWindow: { window: 1_000_000, maxOutput: 384_000, meter: () => () => 500 },
    });
    const input = { kind: 'control', text: 'Справка', chatId: scope.chatId, scope } as const;
    expect(await compose({ ...input, initiative: true })).toMatchObject({ origin: 'model' });
    expect(complete.mock.calls[0]?.[0].maxOutputTokens).toBe(50);
    expect(await compose({ ...input, initiative: true })).toMatchObject({ origin: 'technical' });
    expect(await compose(input)).toMatchObject({ origin: 'model' });
    expect(complete.mock.calls[1]?.[0].maxOutputTokens).toBe(510);
    expect(await compose(input)).toMatchObject({ origin: 'technical' });
    expect(complete).toHaveBeenCalledTimes(2);
  } finally {
    await storage.close();
    files.cleanup();
  }
});
