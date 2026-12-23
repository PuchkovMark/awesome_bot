import { createAttemptSummary } from '../src/core/agent-loop/summary';
import { expect, test, vi } from 'vitest';
import { openStorage } from '../src/storage';
import { scopeFor } from './helpers/connection-scope';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { longTaskStore } from '../src/storage/long-task-store';
import { linkTaskReply } from '../src/storage/long-task-queue';
import { controlTask } from '../src/storage/task-control';
import type { ChannelAdapter } from '../src/contracts/adapter';
import type { AuthoredReply, PersonaReplies } from '../src/contracts/persona-reply';
import type { ActionPort } from '../src/contracts/actions';
import { planText } from '../src/core/agent-loop/long-task';
import { showCancellation, showPlan } from '../src/app/long-task-progress';
import { taskSession } from '../src/app/long-task-runner';

const plan = { title: 'Карта', stages: ['Найти место', 'Сверить маршрут'] };
const technical = 'Модель недоступна.';
const noAction = async (): Promise<never> => {
  throw Error('Неожиданное действие');
};

async function setup(editable = true, filePlan = false) {
  const storage = await openStorage(':memory:');
  const scope = scopeFor(storage, 'vk:2000000069');
  const author = 'vk:25';
  const now = Date.now();
  await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: now });
  const controller = new AbortController();
  const { signal } = controller;
  const request = (id: string, text: string, parent: string | null = null) =>
    lifecycleBackend(storage).transaction(scope, (db) => {
      const messageId = Number(
        db
          .prepare(
            "INSERT INTO messages(chat_id,platform_message_id,user_id,role,author_name,timestamp,text,reply_to_message_id) VALUES(?,?,?,'user','А',?,?,?)",
          )
          .run(scope.chatId, id, author, now, text, parent).lastInsertRowid,
      );
      const jobId = Number(
        db
          .prepare(
            "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,owner,route_group) VALUES(?,?,?,?,?,'running','test',1)",
          )
          .run(scope.chatId, scope.generation, messageId, now, now + 600000).lastInsertRowid,
      );
      if (parent) linkTaskReply(db, scope, jobId, now);
      return { messageId, jobId };
    });
  const { messageId, jobId } = request('101', 'Маршрут');
  const store = longTaskStore(storage, scope, jobId);
  const current = () => !signal.aborted;
  const work = {
    jobId,
    messageId,
    scope,
    signal,
    isCurrent: current,
    route: null,
    recordTrace() {},
  };
  const perform = vi.fn<ActionPort['perform']>(async (_scope, action, allow) => {
    if (!(await allow())) return { status: 'rejected' };
    return {
      status: 'confirmed',
      messageId: '888',
      version: (action.version ?? 0) + 1,
      timestamp: now,
    };
  });
  const authored = (text: string): AuthoredReply => ({
    chatId: scope.chatId,
    origin: 'model',
    text: 'Что ж, за дело!\n' + text,
    current,
    version: null,
  });
  const compose = vi.fn<PersonaReplies>(async ({ text }) => authored(text));
  const adapter: ChannelAdapter = {
    platform: 'vk',
    capabilities: noAction,
    start: noAction,
    send: noAction,
    sendTyping: noAction,
    getUserName: noAction,
    planAuthor: 'vk:-314',
    planCapability: () => (editable ? 'edit' : 'static'),
    actions: { perform },
    personaReplies: compose,
  };
  const show = () => showPlan(storage, adapter, work, store.read()!, 6, current);
  const recorded = () =>
    lifecycleBackend(storage).transaction(scope, (db) =>
      db
        .prepare("SELECT text FROM messages WHERE chat_id=? AND platform_message_id='888'")
        .pluck()
        .get(scope.chatId),
    );
  const session = (continued = false, input = work) =>
    taskSession({
      storage,
      adapter,
      work: continued ? { ...input, longTurn: 1 } : input,
      ...(input.jobId !== jobId && { reply: '888' }),
      ...(continued && { stage: store.read()! }),
      author,
      initialSources: [input.messageId],
      expandedHelpers: false,
      inputLimit: 64000,
      maxSteps: 6,
      perMinute: 6,
      session: {
        current,
        schemas: async () => [],
        helperSteps: () => 1,
        helperSummary: () => [[{ input: 8, output: 5 }]],
        beginBatch() {},
        execute: noAction,
        sourceIds: () => [input.messageId],
        trace: () => [],
        labels: () => [],
      },
      select: async (active) =>
        active
          ? { mode: 'update', plan, redo: [2] }
          : { mode: 'plan', plan: filePlan ? { ...plan, format: 'txt' } : plan },
    });
  const begin = () => session().longTask!.prepare();
  const cancel = () => controlTask(storage, scope, author, '101', true);
  return {
    storage,
    scope,
    jobId,
    store,
    current,
    signal,
    perform,
    compose,
    authored,
    adapter,
    begin,
    session,
    show,
    recorded,
    cancel,
    amend: () =>
      session(false, { ...work, ...request('102', 'Встреча в 19:30', '888') }).longTask!.prepare(),
    revoke: () => controller.abort(),
  };
}

test.each([true, false])(
  'План и каждая видимая правка оформлены выбранным персонажем, редактирование %s',
  async (editable) => {
    const f = await setup(editable);
    try {
      expect(await f.begin()).toMatchObject({ resumeLongTask: true });
      const task = f.store.read()!;
      expect(f.perform.mock.calls[0]?.[1]).toMatchObject({
        kind: 'publish',
        text: f.authored(planText(task, !editable)).text,
      });
      expect(f.recorded()).toBe(f.perform.mock.calls[0]?.[1].text);
      expect(f.compose.mock.calls[0]?.[0]).toMatchObject({
        scope: f.scope,
        chatId: f.scope.chatId,
        kind: 'plan',
        key: 'plan:' + f.jobId + ':1',
      });
      f.store.save(1, 'Остановимся у озера.', [], 1);
      await f.show();
      if (editable) {
        expect(f.perform.mock.calls[1]?.[1]).toMatchObject({
          kind: 'edit',
          target: '888',
          version: 1,
          text: expect.stringContaining('✅ Найти место'),
        });
        f.store.pause(2, 'input', 'Где встречаемся?');
        await f.show();
        expect(f.recorded()).toBe(f.authored(planText(f.store.read()!)).text);
        expect(f.recorded()).toContain('Где встречаемся?');
      }
      await f.show();
      expect(f.compose).toHaveBeenCalledTimes(editable ? 3 : 1);
      expect(f.perform).toHaveBeenCalledTimes(editable ? 3 : 1);
    } finally {
      await f.storage.close();
    }
  },
);

test('При технической ошибке оформления первого плана нет этапов и повторного вызова модели', async () => {
  const f = await setup();
  try {
    f.compose.mockResolvedValueOnce({ ...f.authored(''), origin: 'technical', text: technical });
    expect(await f.begin()).toMatchObject({
      outcome: 'completed',
      result: { kind: 'complete', text: technical },
      authored: { text: technical, technical: true },
    });
    expect(f.store.exists()).toBe(false);
    expect(f.perform).not.toHaveBeenCalled();
    expect(f.compose).toHaveBeenCalledOnce();
  } finally {
    await f.storage.close();
  }
});
test('При сверке потерянной квитанции запрашивается тот же текст с запретом новой генерации', async () => {
  const f = await setup();
  try {
    f.perform.mockResolvedValueOnce({ status: 'unknown' });
    expect(await f.begin()).toMatchObject({ resumeLongTask: true });
    expect(f.store.read()?.message).toBeNull();
    await f.show();
    const first = f.perform.mock.calls[0]![1];
    expect(f.compose.mock.calls[1]?.[0]).toMatchObject({ key: first.id, reconcileOnly: true });
    expect(f.perform.mock.calls[1]?.[1]).toEqual({ ...first, reconcileOnly: true });
    expect(f.store.read()?.shown).toBe(1);
  } finally {
    await f.storage.close();
  }
});
test.each(['confirmed', 'unknown', 'revoked'] as const)(
  'Ответ на вопрос в плане после обрыва правки, сверка %s',
  async (receipt) => {
    const f = await setup();
    try {
      await f.begin();
      f.store.save(1, 'В парке.', [], 1);
      const pending = f.store.pause(2, 'input', 'Когда встречаемся?')!;
      const interrupted = new AbortController();
      f.perform.mockImplementationOnce(async (scope) => {
        // VK уже изменил план, но ход прервался до записи квитанции.
        lifecycleBackend(f.storage).recovery.observeRecapChange(
          scope.chatId,
          '888',
          false,
          () => true,
        );
        interrupted.abort();
        return { status: 'confirmed', messageId: '888', version: 2 };
      });
      await showPlan(
        f.storage,
        f.adapter,
        { scope: f.scope, jobId: f.jobId, signal: interrupted.signal },
        pending,
        6,
        f.current,
      );
      expect(f.store.read()).toMatchObject({ state: 'input', pending: 3, shown: 1 });
      const sent = f.perform.mock.calls[1]![1];
      f.perform.mockImplementationOnce(async () => {
        if (receipt === 'revoked') f.revoke();
        if (receipt === 'unknown') return { status: 'unknown' };
        return { status: 'confirmed', messageId: '888', version: 2 };
      });
      const outcome = await f.amend();
      expect(f.perform.mock.calls[2]?.[1]).toEqual({ ...sent, reconcileOnly: true });
      expect(f.compose.mock.calls[2]?.[0]).toMatchObject({ key: sent.id, reconcileOnly: true });
      if (receipt === 'revoked') {
        expect(outcome).toMatchObject({ outcome: 'interrupted' });
        expect(f.store.read()).toMatchObject({
          state: 'input',
          pending: 3,
          revision: 3,
          clarification: null,
        });
        return;
      }
      expect(f.store.read()).toMatchObject({
        state: 'active',
        question: null,
        pending: null,
        revision: 4,
        clarification: 'Встреча в 19:30',
        sections: ['В парке.'],
        fixed: receipt === 'unknown' ? 1 : 0,
      });
      if (receipt === 'confirmed') {
        expect(f.perform.mock.calls[3]?.[1]).toMatchObject({
          kind: 'edit',
          target: '888',
          version: 2,
        });
        expect(f.store.read()).toMatchObject({ shown: 4, version: 3 });
      } else {
        expect(f.perform).toHaveBeenCalledTimes(3);
        expect(f.recorded()).not.toContain('Когда встречаемся?');
      }
    } finally {
      await f.storage.close();
    }
  },
);
test('Автор может остановить работу при задержанном оформлении первого плана', async () => {
  const f = await setup();
  const pending = Promise.withResolvers<AuthoredReply>();
  const called = Promise.withResolvers<void>();
  try {
    f.compose.mockImplementationOnce(async () => {
      called.resolve();
      return pending.promise;
    });
    const result = f.begin();
    await Promise.race([called.promise, result]);
    expect(f.store.read()?.pending).toBeNull();
    expect(f.cancel().jobId).toBe(f.jobId);
    pending.resolve(f.authored('Запоздалый план'));
    expect(await result).toEqual({ outcome: 'interrupted' });
    expect(f.perform).not.toHaveBeenCalled();
  } finally {
    await f.storage.close();
  }
});
test('Отмена выполняется до формулировки и правит только действующую версию сообщения', async () => {
  const f = await setup();
  try {
    await f.begin();
    const cancelled = f.cancel().cancelled!;
    expect(f.store.exists()).toBe(false);
    await showCancellation(f.storage, f.adapter, f.scope, f.jobId, cancelled, f.signal, f.current);
    const request = f.compose.mock.calls[1]?.[0];
    expect(request?.kind).toBe('plan');
    expect(request?.text).toContain('отменена');
    expect(f.recorded()).toBe(f.authored(request!.text).text);
    expect(f.perform.mock.calls[1]![1]).toMatchObject({
      kind: 'edit',
      target: '888',
      version: 1,
      text: f.recorded(),
    });
  } finally {
    await f.storage.close();
  }
});
test('Отложенная правка после отмены не перезаписывает подтверждённый результат отмены', async () => {
  const f = await setup();
  const waiting = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  try {
    await f.begin();
    f.store.save(1, 'В парке.', [], 1);
    f.compose.mockImplementationOnce(async ({ text }) => {
      started.resolve();
      await waiting.promise;
      return f.authored(text);
    });
    const progress = f.show();
    await Promise.race([started.promise, progress]);
    const cancelled = f.cancel().cancelled!;
    await showCancellation(f.storage, f.adapter, f.scope, f.jobId, cancelled, f.signal, f.current);
    waiting.resolve();
    await progress;
    expect(f.perform).toHaveBeenCalledTimes(2);
    expect(f.recorded()).toContain('Работа отменена');
    expect(f.store.exists()).toBe(false);
  } finally {
    waiting.resolve();
    await f.storage.close();
  }
});
test.each(['версия', 'адресат', 'отметки'] as const)(
  'Отбрасывается неверный текст плана, нарушены %s',
  async (variant) => {
    const f = await setup();
    try {
      f.compose.mockImplementationOnce(async ({ text }) => ({
        ...f.authored(variant === 'отметки' ? text + text : text),
        ...(variant === 'адресат' && { chatId: 'vk:1' as const }),
        ...(variant === 'версия' && { current: () => false }),
      }));
      expect(await f.begin()).toEqual({ outcome: 'interrupted' });
      expect(f.perform).not.toHaveBeenCalled();
      expect(f.store.exists()).toBe(false);
    } finally {
      await f.storage.close();
    }
  },
);

test('обязательный источник запрашивается в том же плане без отметки о завершении', async () => {
  const f = await setup();
  try {
    await f.begin();
    const tools = f.session(true);
    await tools.longTask!.prepare();
    const input = {
      system: '',
      messages: [{ role: 'user' as const, text: '{}' }],
      maxOutputTokens: 1000,
      sessionId: 'task',
    };
    const issued = await tools.schemas(input);
    const question = 'Пришлёте положение турнира?';
    expect(
      await tools.execute(
        { id: 'q', name: 'ask_task_author', arguments: JSON.stringify({ question }) },
        issued,
      ),
    ).toMatchObject({ kind: 'task_handled' });
    await tools.longTask!.finish(
      { kind: 'complete', text: '', summary: createAttemptSummary().snapshot(1) },
      [],
    );
    expect(f.store.read()).toMatchObject({ state: 'input', question, completed: 0, sections: [] });
    expect(f.perform.mock.calls.at(-1)?.[1]).toMatchObject({
      kind: 'edit',
      target: '888',
      text: expect.stringContaining(question),
    });
    const system = tools.decorate!(input, 0).system;
    expect(system).toContain('ask_task_author');
    expect(system).toContain('обязательного источника');
    expect(system).toContain('пустой таблицы');
  } finally {
    await f.storage.close();
  }
});

test('Для файла нельзя остановить план вопросом о доставке, но можно уточнить ставку', async () => {
  const f = await setup(true, true);
  try {
    await f.begin();
    const tools = f.session(true);
    await tools.longTask!.prepare();
    const input = {
      system: '',
      messages: [{ role: 'user' as const, text: '{}' }],
      maxOutputTokens: 1000,
      sessionId: 'task',
    };
    const issued = await tools.schemas(input);
    expect(tools.decorate!(input, 0).system).toContain('в этот же разговор');
    const ask = (args: object) =>
      tools.execute({ id: 'a', name: 'ask_task_author', arguments: JSON.stringify(args) }, issued);
    expect(await ask({ question: 'Куда приложить TXT?' })).toContain('missing_input_required');
    expect(await ask({ question: 'Прислать текстом?', missing: 'delivery' })).toContain(
      'missing_input_required',
    );
    expect(f.store.read()?.state).toBe('active');
    const question = 'Сколько стоит час аренды?';
    expect(await ask({ question, missing: 'condition' })).toMatchObject({ kind: 'task_handled' });
    await tools.longTask!.finish(
      { kind: 'complete', text: '', summary: createAttemptSummary().snapshot(1) },
      [],
    );
    expect(f.store.read()).toMatchObject({ state: 'input', question });
  } finally {
    await f.storage.close();
  }
});
