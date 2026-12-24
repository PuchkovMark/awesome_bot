import { expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import {
  fixture as applicationFixture,
  peer,
  chat,
  until,
} from '../../../tests/helpers/application-response-fixture';
import { remindersFixture } from '../../../tests/helpers/application-reminders-fixture';
import { storageFixture } from '../../../tests/helpers/storage-fixture';
import { createAuthorizationService } from '../../../src/core/authorization/service';
import { runBackup } from '../../../src/app/database-backup';
import { authConfig } from '../../../tests/helpers/authorization-fixture';
import { openStorage } from '../../../src/storage/index';
import { personalDataStore } from '../../../src/storage/personal-data-store';
import { lifecycleBackend } from '../../../src/storage/lifecycle-store';
import { inQuietHours, readChatControl } from '../../../src/storage/chat-control-store';
import { disclosureStore } from '../../../src/storage/chat-disclosure-store';

// Возвращаем проверке подтверждение страницы из штатного входного обработчика.
// Исходные события и квитанции хранит обычная подмена VK проекта.
const observed = vi.hoisted(() => ({ lastPage: undefined as Promise<boolean> | undefined }));
vi.mock(import('../../../src/channels/vk/channel'), async (original) => {
  const channel = await original();
  return {
    ...channel,
    createVkChannel(options, dependencies = {}) {
      const transport = dependencies.transport;
      if (!transport) return channel.createVkChannel(options, dependencies);
      return channel.createVkChannel(options, {
        ...dependencies,
        transport: {
          run(listener, signal) {
            return transport.run(
              {
                ...listener,
                onUpdates(updates) {
                  const result = listener.onUpdates(updates);
                  observed.lastPage = Promise.resolve(result).then((value) => value !== false);
                  return result;
                },
              },
              signal,
            );
          },
        },
      });
    },
  };
});

function lastPage() {
  return observed.lastPage;
}

async function fixture(options?: Parameters<typeof applicationFixture>[0]) {
  const app = await applicationFixture(options);
  return {
    ...app,
    auditPage(text: string, from: number, destination: number, cmid?: number) {
      observed.lastPage = undefined;
      app.submit(text, from, undefined, destination, false, cmid);
      const completed = lastPage();
      if (!completed) throw Error('Подмена VK не передала событие.');
      return completed;
    },
  };
}

const notice = 'Синтетическое уведомление.';
const person = 'vk:41';
const neighbor = peer + 1;
const reminderRequest = 'Напомни мне через 1 минуту взять билет';
function log(observation: string, result: unknown) {
  console.log(observation, JSON.stringify(result));
}

test('личная служебная команда после перезапуска с двумя действующими беседами', async () => {
  const app = await fixture({ profileNotice: notice });
  try {
    await app.connectGroup(neighbor);
    expect(await app.auditPage('Начать', 41, 41)).toBe(true);
    await until(() =>
      expect(
        app.sends.some((x) => x.peer_id === 41 && x.text.startsWith('Доступные команды')),
      ).toBe(true),
    );
    await app.restart();
    const start = app.sends.length;
    const before = app.db
      .prepare('SELECT state,pause_reason FROM chat_connections WHERE chat_id=?')
      .get(person);
    const ack = await app.auditPage('/статус-удаления', 41, 41, 100);
    const repeated = await app.auditPage('/статус-удаления', 41, 41, 100);
    const after = app.db
      .prepare('SELECT state,pause_reason FROM chat_connections WHERE chat_id=?')
      .get(person);
    const sends = app.sends
      .slice(start)
      .filter((x) => x.peer_id === 41)
      .map((x) => x.text);
    const normal = await app.auditPage('/помощь', 41, 41);
    const recovered = await app.auditPage('/статус-удаления', 41, 41);
    await until(() =>
      expect(app.sends.filter((x) => x.peer_id === 41).at(-1)?.text).toBe(
        'Подтверждённого удаления пока нет.',
      ),
    );
    log('PRIVATE_PAGE', {
      before,
      ack,
      repeated,
      after,
      sends,
      normal,
      recovered,
      answer: app.sends.filter((x) => x.peer_id === 41).at(-1)?.text,
    });
    expect([ack, repeated, normal, recovered]).toEqual([false, false, true, true]);
    expect(sends).toEqual([]);
  } finally {
    await app.close();
  }
});

test('старое событие владельца после новой редакции уведомления', async () => {
  const app = await fixture({ profileNotice: notice });
  try {
    const second = await app.connectGroup(neighbor);
    const editA = '/текст-уведомления Редакция А';
    await app.auditPage(editA, 73, 73, 120);
    await app.auditPage('/текст-уведомления Редакция Б', 73, 73, 140);
    const store = disclosureStore(app.storage);
    const current = store.latest()!;
    for (const scope of [app.scope, second]) store.ensure(scope, 'update', current.version);
    await until(() =>
      expect([store.gate(app.scope).version, store.gate(second).version]).toEqual([
        current.version,
        current.version,
      ]),
    );
    const before = app.sends.length;
    const ack = await app.auditPage(editA, 73, 73, 120);
    const gates = [app.scope, second].map((scope) => store.gate(scope));
    const decisions = gates.map((g) => g.version);
    const first = await app.auditPage('Пенёк, подскажи про встречу', 41, peer, 201);
    const next = await app.auditPage('Пенёк, подскажи про встречу', 41, neighbor, 201);
    const jobs = app.db
      .prepare(
        'SELECT count(*) FROM queue_jobs j JOIN messages m ON m.id=j.message_id WHERE m.platform_message_id=?',
      )
      .pluck()
      .get('201');
    const rows = app.db
      .prepare('SELECT version,profile_notice FROM disclosure_versions ORDER BY version')
      .all();
    const entries = app.db
      .prepare("SELECT chat_id FROM messages WHERE text='Пенёк, подскажи про встречу'")
      .all();
    log('NOTICE_REPLAY', {
      ack,
      rows,
      gates,
      first,
      next,
      entries,
      jobs,
      ownerReplies: app.sends
        .slice(before)
        .filter((m) => m.peer_id === 73)
        .map((m) => m.text),
    });
    expect(rows).toHaveLength(4);
    expect(decisions).toEqual([null, null]);
    expect(entries).toHaveLength(2);
    expect(jobs).toBe(0);
  } finally {
    await app.close();
  }
});

test('открытая личка, технический перезапуск, срок без входящих', async () => {
  const start = Date.UTC(2026, 10, 25, 23, 59, 30);
  const app = await remindersFixture(start);
  try {
    app.send(reminderRequest);
    await until(() => expect(app.sends.some((x) => x.text.startsWith('Напомню вам'))).toBe(true));
    const confirmation = app.sends.at(-1)?.text;
    const due = start + 60000;
    expect(app.pending()[0]?.dueAt).toBe(due);
    await app.halt();
    app.at(start + 20000);
    await app.launch();
    await app.resolve(chat);
    app.send('Пенёк, напомни мне через 10 минут вынести пакет', 41, peer);
    await until(() => expect(app.sends.at(-1)?.text).toContain('разрешите сообщения'));
    const groupHint = app.sends.at(-1)?.text;
    const paused = app.db
      .prepare('SELECT state,pause_reason FROM chat_connections WHERE chat_id=?')
      .get(person);
    app.at(due);
    await new Promise((r) => setTimeout(r, 60));
    const onTime = app.pending()[0]?.state;
    app.at(due + 900001);
    await until(() => expect(app.pending()[0]?.state).toBe('missed'));
    const deliveries = app.sends.filter((x) => x.text.startsWith('Напоминание.')).length;
    app.send('Мои напоминания');
    await until(() => expect(app.sends.at(-1)?.text).toContain('срок пропущен'));
    log('REMINDER_RESTART', {
      confirmation,
      groupHint,
      paused,
      onTime,
      deliveries,
      after: app.pending(),
      list: app.sends.at(-1)?.text,
    });
    expect(onTime).toBe('pending');
    expect(deliveries).toBe(0);
  } finally {
    await app.close();
  }
});

test('скрытие после снимка и согласованность тихих часов двух бесед', async () => {
  const files = storageFixture();
  const cfg = { databasePath: files.path, messageRetentionDays: 30 };
  const start = Date.UTC(2026, 10, 25, 12);
  let closed = false;
  const app = await fixture({
    files,
    startAt: start,
    profileNotice: notice,
    greetings: { members: [41, 73] },
  });
  try {
    const second = await app.connectGroup(neighbor);
    await app.auditPage('/режим активный', 73, peer, 280);
    expect(readChatControl(app.db, chat).mode).toBe('active');
    app.at(2000);
    const auth = await createAuthorizationService({
      config: authConfig,
      store: app.storage.authorization,
    });
    try {
      for (const [scope, value] of [
        [app.scope, 'Керамика'],
        [second, 'Шахматы'],
      ] as const) {
        const entered = await app.auditPage(
          'Моё увлечение — ' + value,
          41,
          Number(scope.chatId.slice(3)),
          301,
        );
        expect(entered).toBe(true);
        const id = app.db
          .prepare('SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?')
          .pluck()
          .get(scope.chatId, '301') as number;
        expect(
          await auth.changeProfileFact(auth.context({ scope, userId: person }), {
            subjectId: person,
            messageId: id,
            change: { kind: 'set', fieldKey: 'interest', value, reliability: 'unverified' },
          }),
        ).toMatchObject({ allowed: true, value: 'recorded' });
      }
    } finally {
      auth.dispose();
    }
    const find = (scope: typeof app.scope, value: string) =>
      app.storage.profileFacts.searchInterests(scope, value).matches.length;
    expect([find(app.scope, 'Керамика'), find(second, 'Шахматы')]).toEqual([1, 1]);
    const snap = await runBackup(cfg, 'create');
    expect(snap).toMatchObject({ ok: true });
    app.at(4000);
    await app.auditPage('/профиль', 41, peer, 401);
    await until(() =>
      expect(app.sends.some((m) => m.peer_id === 41 && m.text.includes('Керамика'))).toBe(true),
    );
    const list = app.sends.findLast((m) => m.peer_id === 41 && m.text.includes('Керамика'))!;
    await until(() =>
      expect(
        app.db
          .prepare('SELECT 1 FROM profile_command_parts WHERE receipt=?')
          .get(String(list.conversation_message_id)),
      ).toBeDefined(),
    );
    app.submit('/скрыть 1', 41, list, 41);
    await until(() =>
      expect(app.sends.some((m) => m.peer_id === 41 && m.text === 'Профиль обновлён.')).toBe(true),
    );
    await app.auditPage('/часовой-пояс Asia/Tokyo', 73, peer, 421);
    await app.auditPage('/тихие-часы 20:00–22:00', 73, peer, 431);
    const before = readChatControl(app.db, chat);
    expect(before.timezone).toBe('Asia/Tokyo');
    expect(before.quietHours).toEqual({ start: 1200, end: 1320 });
    expect([find(app.scope, 'Керамика'), find(second, 'Шахматы')]).toEqual([0, 1]);
    const samples = [Date.UTC(2026, 10, 25, 12), Date.UTC(2026, 10, 25, 18)];
    const beforeQuiet = samples.map((t) => inQuietHours(before, t));
    const beforeReply = await observeScheduledInitiative(app, 451);
    expect(beforeReply.status).toBe('suppressed');
    expect(beforeReply.sends).toEqual([]);
    await app.close();
    closed = true;
    const hooks = { now: () => start + 5000 };
    const verification = await runBackup(cfg, 'verify', hooks);
    const restore = await runBackup(cfg, 'restore', hooks);
    expect([verification.ok, restore.ok]).toEqual([true, true]);
    const db = new Database(files.path, { readonly: true });
    const st = await openStorage(files.path);
    try {
      const after = readChatControl(db, chat);
      const life = lifecycleBackend(st);
      const match = [
        st.profileFacts.searchInterests(life.current(chat), 'Керамика').matches.length,
        st.profileFacts.searchInterests(life.current(second.chatId), 'Шахматы').matches.length,
      ];
      const afterQuiet = samples.map((t) => inQuietHours(after, t));
      log('RESTORE', {
        verified: 'verification' in verification ? verification.verification?.access : undefined,
        restore: restore.outcome,
        beforeZone: before.timezone,
        afterZone: after.timezone,
        afterHours: after.quietHours,
        beforeQuiet,
        afterQuiet,
        visibility: match,
        neighbor: readChatControl(db, second.chatId).timezone,
      });
      expect(match).toEqual([0, 1]);
      expect(beforeQuiet).toEqual([true, false]);
      expect(afterQuiet).toEqual([false, true]);
      expect(after.timezone).toBe('Europe/Moscow');
    } finally {
      db.close();
      await st.close();
    }
    const reopened = await fixture({
      files,
      startAt: start + 8000,
      resume: true,
      profileNotice: notice,
      greetings: { members: [41, 73] },
    });
    try {
      const afterReply = await observeScheduledInitiative(reopened, 551);
      log('RESTORE_DELIVERY', { beforeReply, afterReply });
      expect(afterReply.status).toBe('delivered');
      expect(afterReply.sends).toEqual([{ peer, text: 'Синтетический ответ' }]);
    } finally {
      await reopened.close();
    }
  } finally {
    if (!closed) await app.close();
    files.cleanup();
  }
});

test('вопрос по имени, цитата отдельной строкой VK и обычное упоминание', async () => {
  const app = await fixture();
  try {
    const inputs = [
      'Пенёк, сколько будет два плюс два?',
      '> Пенёк, подскажи время встречи',
      '«Пенёк, подскажи время встречи»',
      '[club314|Пенёк], сколько будет два плюс два?',
    ];
    const observations = [];
    for (const [i, input] of inputs.entries()) {
      const cmid = 500 + i * 10;
      await app.auditPage(input, 41, peer, cmid);
      const row = app.db
        .prepare(
          'SELECT m.purpose,j.id AS job FROM messages m LEFT JOIN queue_jobs j ON j.message_id=m.id WHERE m.chat_id=? AND m.platform_message_id=?',
        )
        .get(chat, String(cmid)) as { job: number | null; purpose: string };
      if (row.job) await app.published(cmid);
      observations.push({
        input,
        journal: row.purpose,
        job: !!row.job,
        replies: app.sends
          .filter((m) => m.reply_message?.conversation_message_id === cmid)
          .map((m) => ({ peer: m.peer_id, text: m.text })),
      });
    }
    log('ADDRESSEE', observations);
    expect(observations.map((o) => o.job)).toEqual([false, true, false, true]);
  } finally {
    await app.close();
  }
});

test('ошибка в выборе области профиля из проверенной лички', async () => {
  const app = await fixture({ profileNotice: notice });
  try {
    await app.connectGroup(neighbor);
    await app.auditPage('Я участвую в беседе', 41, peer, 210);
    await app.auditPage('Я участвую во второй беседе', 41, neighbor, 211);
    await app.auditPage('/помощь профиль', 41, 41, 220);
    await until(() => expect(app.sends.at(-1)?.text).toMatch(/^Профиль\n/u));
    const start = app.sends.length;
    await app.auditPage('/профиль 2000000042', 41, 41, 230);
    const malformed = app.sends
      .slice(start)
      .filter((x) => x.peer_id === 41)
      .map((x) => x.text);
    const beforeMissing = app.sends.length;
    const missingAck = await app.auditPage('/профиль vk:2000000043', 41, 41, 240);
    const missing = app.sends
      .slice(beforeMissing)
      .filter((x) => x.peer_id === 41)
      .map((x) => x.text);
    await app.auditPage('/профиль vk:2000000042', 41, 41, 250);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Профиль в'));
    log('PROFILE_INPUT', { malformed, missingAck, missing, correct: app.sends.at(-1)?.text });
    expect(malformed).toEqual(['Откройте /профиль заново и ответьте на сообщение списка.']);
    expect(missing).toEqual([]);
  } finally {
    await app.close();
  }
});

test('первое личное уведомление дошло без квитанции, повтор через минуту', async () => {
  const app = await fixture({ profileNotice: notice, greetings: { members: [41] } });
  try {
    app.at(1000);
    app.failSend((text) => (text.includes(notice) ? 'unknownAfterDelivery' : undefined));
    await app.auditPage('Начать', 41, 41, 600);
    await until(() =>
      expect(
        app.db
          .prepare('SELECT state FROM disclosure_publications WHERE chat_id=?')
          .pluck()
          .get(person),
      ).toBe('unknown'),
    );
    const delivered = app.sends.filter((m) => m.peer_id === 41).map((m) => m.text);
    app.failSend(undefined);
    app.at(61000);
    const start = app.sends.length;
    const ack = await app.auditPage('/помощь', 41, 41, 620);
    log('NOTICE_UNKNOWN', {
      delivered,
      ack,
      after: app.sends
        .slice(start)
        .filter((m) => m.peer_id === 41)
        .map((m) => m.text),
      state: app.db
        .prepare('SELECT state,attempt,receipt FROM disclosure_publications WHERE chat_id=?')
        .get(person),
      modelCalls: app.complete.mock.calls.length,
    });
    expect(app.sends.slice(start).filter((m) => m.peer_id === 41)).toEqual([]);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('анкета сохранена до отказа VK, повтор и соседняя беседа', async () => {
  const app = await fixture({ profileNotice: notice, greetings: { members: [41, 73] } });
  try {
    await app.connectGroup(neighbor);
    app.at(1500);
    const state = (id: number) =>
      app.db
        .prepare('SELECT state FROM questionnaire_progress WHERE chat_id=? AND user_id=?')
        .pluck()
        .get('vk:' + id, person);
    for (const dest of [peer, neighbor]) {
      await app.auditPage('/анкета', 41, dest, 701);
      await until(() => expect(state(dest)).toBe('active'));
    }
    app.complete.mockImplementation(async (request) => {
      const data = JSON.parse(request.messages[0]!.text!);
      return {
        kind: 'complete',
        text: JSON.stringify(
          Object.fromEntries(
            data.questions.map((q: { position: number }) => [
              q.position,
              q.position === 2 ? 'Ира' : null,
            ]),
          ),
        ),
        usage: { input: 15, output: 10 },
      };
    });
    app.failSend((text) => (text === 'Спасибо! Анкета заполнена.' ? 901 : undefined));
    app.at(3000);
    await app.auditPage('Пенёк, я Ира', 41, peer, 730);
    await until(() => expect(state(peer)).toBe('completed'));
    const trace = await app.trace(730);
    await app.auditPage('Пенёк, я Ира', 41, peer, 730);
    app.failSend(undefined);
    await app.auditPage('/анкета', 41, peer, 750);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Ира'));
    log('FORM_SEND', {
      state: [state(peer), state(neighbor)],
      thanks: app.sends.filter((x) => x.text === 'Спасибо! Анкета заполнена.').length,
      calls: app.complete.mock.calls.length,
      publication: trace.payload.publication.status,
      card: app.sends.at(-1)?.text,
      peer: app.sends.at(-1)?.peer_id,
    });
    expect([state(peer), state(neighbor), app.complete.mock.calls.length]).toEqual([
      'completed',
      'active',
      1,
    ]);
  } finally {
    await app.close();
  }
});

test('записанный в журнал отказ от профиля при кратковременной ошибке SQLite', async () => {
  const app = await fixture({ profileNotice: notice, greetings: { members: [41, 73] } });
  try {
    const second = await app.connectGroup(neighbor);
    app.at(2000);
    for (const dest of [peer, neighbor])
      expect(await app.auditPage('Сообщение участника', 41, dest, 881)).toBe(true);
    const choices = () =>
      app.db
        .prepare('SELECT chat_id FROM personal_profile_choices WHERE user_id=? ORDER BY chat_id')
        .pluck()
        .all(person);
    const store = personalDataStore(app.storage);
    const allowed = () =>
      [app.scope, second].map((scope) => store.profileAllowed(scope, person, Date.now()));
    expect(allowed()).toEqual([true, true]);
    // Однократный отказ записи выбора в выделенной временной БД стенда.
    app.db.exec(
      "CREATE TRIGGER audit_write_failure BEFORE INSERT ON personal_profile_choices BEGIN SELECT RAISE(ABORT, 'audit transient write'); END",
    );
    const first = await app.auditPage('/отключить-профиль', 41, peer, 900);
    app.db.exec('DROP TRIGGER audit_write_failure');
    const replay = await app.auditPage('/отключить-профиль', 41, peer, 900);
    const retained = app.db
      .prepare("SELECT count(*) FROM messages WHERE chat_id=? AND platform_message_id='900'")
      .pluck()
      .get(chat);
    const afterReplay = {
      choices: choices(),
      allowed: allowed(),
      dm: app.sends.filter((x) => x.peer_id === 41).map((x) => x.text),
    };
    const fresh = await app.auditPage('/отключить-профиль', 41, peer, 910);
    await until(() =>
      expect(app.sends.some((x) => x.peer_id === 41 && x.text.includes('отключено'))).toBe(true),
    );
    log('COMMAND_COMMIT', {
      first,
      replay,
      retained,
      afterReplay,
      fresh,
      afterFresh: choices(),
      freshAllowed: allowed(),
      reply: app.sends.filter((x) => x.peer_id === 41).at(-1)?.text,
    });
    expect([first, replay, fresh]).toEqual([false, true, true]);
    expect(afterReplay).toEqual({ choices: [], allowed: [true, true], dm: [] });
    expect(choices()).toEqual([chat]);
    expect(allowed()).toEqual([false, true]);
  } finally {
    await app.close();
  }
});

async function observeScheduledInitiative(app: Awaited<ReturnType<typeof fixture>>, cmid: number) {
  await app.auditPage('Кто-нибудь, помогите разобраться с расписанием', 41, peer, cmid);
  const trace = await app.trace(cmid);
  return {
    status: trace.payload.publication.status,
    sends: app.sends
      .filter((sent) => sent.reply_message?.conversation_message_id === cmid)
      .map((sent) => ({ peer: sent.peer_id, text: sent.text })),
  };
}
