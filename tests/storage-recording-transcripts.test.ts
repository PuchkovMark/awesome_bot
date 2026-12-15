import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { expect, test } from 'vitest';
import { readPersonalExport } from '../src/storage/personal-export';
import { recordingTranscripts } from '../src/storage/recording-transcripts';
import { fixture, peer, until } from './helpers/application-response-fixture';
import {
  mockVoice,
  recording,
  submitVoice,
  row,
  hideVoice,
  type App,
} from './helpers/recorded-voice';

const history = (app: App, query: string) =>
  app.storage.contextMessages.history(app.scope, {
    kind: 'search',
    cutoffId: Number.MAX_SAFE_INTEGER,
    query,
    limit: 10,
  }).rows;

test('выгрузка автора и полнотекстовый поиск сохраняют исходную дату и порядок разных вложений', async () => {
  const app = await fixture();
  try {
    await app.connectGroup(peer + 1);
    const id = app.submit('Планы на май', 41, undefined, peer, false, undefined, [
      recording('Поливаем розы первого мая.'),
      { type: 'video' },
      recording('Потом смотрим пионы.', 33),
    ]);
    await app.journaled(id);
    const second = submitVoice(app, 'Поливаем розы второго мая.', '', 52);
    await app.journaled(second);
    const correction = app.submit('Поправка. Поливаем розы только третьего мая.', 41);
    await app.journaled(correction);
    submitVoice(app, 'Поливаем розы в соседнем чате.', '', 55, peer + 1);
    const exported = readPersonalExport(app.db, app.scope, 'vk:41', Date.now());
    expect(exported.messages).toContainEqual(
      expect.objectContaining({
        platform_message_id: String(id),
        text: 'Планы на май',
        voice_transcript: 'Поливаем розы первого мая.\nПотом смотрим пионы.',
      }),
    );
    expect(JSON.stringify(exported.messages)).not.toMatch(
      /второго|соседнем|private\.ogg|voice\.userapi/u,
    );
    expect(history(app, 'розы').map((m) => [m.userId, m.messageId])).toEqual([
      ['vk:41', String(correction)],
      ['vk:52', String(second)],
      ['vk:41', String(id)],
    ]);
    expect(history(app, 'пионы')[0]?.timestamp).toBe(app.message(id).date * 1000);
    hideVoice(app, id, true);
    expect(history(app, 'пионы')).toHaveLength(0);
    expect(recordingTranscripts(app.storage).get(app.scope, row(app, id)!.id)).toEqual([]);
    expect(
      JSON.stringify(readPersonalExport(app.db, app.scope, 'vk:41', Date.now()).messages),
    ).not.toContain('пионы');
  } finally {
    await app.close();
  }
}, 10000);

test('поздний текст дополняет журнал после пустого ответа. Вложение нельзя заменить', async () => {
  const voice = mockVoice();
  voice.transcribe.mockResolvedValue({ kind: 'failed', cpuMs: 12 });
  const app = await fixture({ voice });
  try {
    const id = submitVoice(app, '');
    await until(() => expect(row(app, id)?.state).toBe('failed'));
    expect(history(app, 'яблони')).toHaveLength(0);
    const changed = submitVoice(app, '');
    await until(() => expect(row(app, changed)?.state).toBe('failed'));
    await app.updateVoice(changed, [recording('Соседние яблони', 33)]);
    expect(history(app, 'яблони')).toHaveLength(0);
    await app.updateVoice(id, [recording('Пенёк, полей яблони.')]);
    expect(history(app, 'яблони')).toHaveLength(1);
    expect(row(app, id)?.decided).toBe(1);
    expect(app.complete).not.toHaveBeenCalled();
    expect(voice.transcribe).toHaveBeenCalledTimes(2);
    app.replay(id);
    await app.emptyPoll();
    expect(history(app, 'яблони')).toHaveLength(1);
    expect(voice.transcribe).toHaveBeenCalledTimes(2);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('истечение и отключение запрещают дозапись. Возврат к работе не собирает пропуски', async () => {
  const app = await fixture({ retentionDays: 10 });
  try {
    const id = submitVoice(app, '');
    await until(() => expect(row(app, id)?.state).toBe('failed'));
    app.db
      .prepare(
        `INSERT INTO history_retention_boundaries(chat_id,generation,expired_through)
    VALUES(?,?,?) ON CONFLICT(chat_id,generation) DO UPDATE SET expired_through=excluded.expired_through`,
      )
      .run(app.scope.chatId, app.scope.generation, Date.now());
    app.at(2000);
    await app.updateVoice(id, [recording('Истекшая реплика')]);
    expect(history(app, 'Истекшая')).toHaveLength(0);
    expect(
      JSON.stringify(readPersonalExport(app.db, app.scope, 'vk:41', Date.now()).messages),
    ).not.toContain('Истекшая');
    await app.storage.chats.update(app.scope, { enabled: false });
    const paused = submitVoice(app, 'Пенёк, пропущенное сообщение');
    await app.emptyPoll();
    await app.storage.chats.update(app.scope, { enabled: true });
    await app.updateVoice(paused, [recording('Пенёк, пропущенное сообщение')]);
    expect(row(app, paused)).toBeUndefined();
    expect(history(app, 'пропущенное')).toHaveLength(0);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('молчаливый режим пополняет историю и запрещает ответ даже на имя', async () => {
  const voice = mockVoice('Пенёк, что решено по поводу теплицы?');
  const app = await fixture({ voice });
  try {
    await app.storage.chats.update(app.scope, { responseMode: 'silent' });
    const id = submitVoice(app);
    await until(() => expect(row(app, id)?.decided).toBe(1));
    expect(history(app, 'теплицы')).toHaveLength(1);
    expect(voice.synthesize).not.toHaveBeenCalled();
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('после запоздалой расшифровки отзываем старую сводку, вектор и незавершённый захват', async () => {
  const app = await fixture();
  try {
    app.db
      .prepare(
        "INSERT OR IGNORE INTO semantic_history_state(chat_id,generation,version,ceiling) VALUES(?,?,'test',0)",
      )
      .run(app.scope.chatId, app.scope.generation);
    const id = submitVoice(app, '', 'Планы');
    await until(() => expect(row(app, id)?.state).toBe('failed'));
    const messageId = row(app, id)!.id;
    const summary = chatSummaryStore(app.storage, 'recap');
    const period = {
      timezone: 'Europe/Moscow',
      from: Date.now() - 1000,
      to: Date.now() + 1000,
      date: '2026-11-23',
    };
    const claim = summary.claim(app.scope, period, 'day', [messageId], [], Date.now());
    if (claim?.kind !== 'owned') throw Error('Ожидался захват');
    summary.finish(app.scope, claim.id, claim.token, 'Прежняя версия');
    app.db
      .prepare(
        "UPDATE semantic_history_items SET vector=zeroblob(1536),claim='old' WHERE message_id=?",
      )
      .run(messageId);
    const read = () =>
      app.db
        .prepare('SELECT ticket,claim,vector FROM semantic_history_items WHERE message_id=?')
        .get(messageId) as { ticket: number; claim: string | null; vector: Buffer | null };
    const first = read();
    expect(first.claim).toBe('old');
    await app.updateVoice(id, [recording('Встречаемся в пятницу.')]);
    expect(summary.current(app.scope, [claim.id])).toBe(false);
    expect(summary.messages(app.scope, [messageId])).toMatchObject([
      { text: 'Планы\nГолосовое сообщение: Встречаемся в пятницу.' },
    ]);
    expect(read()).toMatchObject({ claim: null, vector: null });
    expect(read().ticket).toBeGreaterThan(first.ticket);
  } finally {
    await app.close();
  }
});

test('смена поколения отсекает старое задание и запрещает возврат текста', async () => {
  const app = await fixture();
  try {
    const id = submitVoice(app, '');
    await until(() => expect(row(app, id)?.state).toBe('failed'));
    const stored = row(app, id)!.id;
    const life = lifecycleBackend(app.storage);
    const current = life.ownerDecision(life.begin(app.scope.chatId), 'new');
    const store = recordingTranscripts(app.storage);
    expect(() =>
      store.save(app.scope, stored, 0, { source: 'platform', text: 'Постороннее' }),
    ).toThrow();
    expect(store.get(current, stored)).toEqual([]);
    expect(store.pending(current)).toEqual([]);
  } finally {
    await app.close();
  }
});

test.each(['vk', 'personal'] as const)(
  'отзыв %s сразу убирает текст, индекс, вектор и данные всех вложений',
  async (mode) => {
    const app = await fixture();
    try {
      app.db
        .prepare(
          "INSERT OR IGNORE INTO semantic_history_state(chat_id,generation,version,ceiling) VALUES(?,?,'test',0)",
        )
        .run(app.scope.chatId, app.scope.generation);
      const id = app.submit('Подпись', 41, undefined, peer, false, undefined, [
        recording('Одуванчики цветут.'),
        recording('Лопухи тоже.', 33),
      ]);
      await app.journaled(id);
      const mid = row(app, id)!.id;
      const actual = () => app.db.prepare('SELECT text FROM messages WHERE id=?').pluck().get(mid);
      const matches = () =>
        app.db
          .prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'одуванчики OR лопухи'")
          .all();
      expect(actual()).toContain('Одуванчики');
      expect(matches()).toHaveLength(1);
      if (mode === 'personal') {
        hideVoice(app, id, true);
        app.db
          .prepare('UPDATE personal_hidden_messages SET disputed=0 WHERE message_id=?')
          .run(mid);
      } else {
        app.db
          .prepare(
            "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(?,?,?,'deleted')",
          )
          .run(mid, app.scope.chatId, app.scope.generation);
      }
      expect(actual()).toBe('Подпись');
      expect(matches()).toEqual([]);
      expect(
        app.db.prepare('SELECT * FROM semantic_history_items WHERE message_id=?').all(mid),
      ).toEqual([]);
      expect(
        app.db.prepare('SELECT * FROM message_voice_recordings WHERE message_id=?').all(mid),
      ).toEqual([]);
      expect(app.db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      await app.close();
    }
  },
);
