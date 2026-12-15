import { expect, test } from 'vitest';
import { speechStore } from '../src/storage/speech-store';
import { fixture, until } from './helpers/application-response-fixture';
import { mockVoice, submitVoice, row } from './helpers/recorded-voice';

test('бесплатное распознавание, готовый текст и фон не создают списаний. Прогноз учитывает только прежнее платное обращение', async () => {
  const voice = mockVoice();
  const app = await fixture({ voice, limit: 20 });
  try {
    const accounting = () => speechStore(app.storage).accounting(app.scope, 0, Date.now() + 1);
    const prepared = submitVoice(app, 'Уже есть текст.');
    const background = submitVoice(app);
    await until(() => expect(row(app, background)?.decided).toBe(1));
    app.replay(prepared);
    app.replay(background);
    await app.emptyPoll();
    expect(accounting()).toEqual({
      platformMs: 2000,
      localMs: 2000,
      failedMs: 0,
      unknownDurations: 0,
      pending: 0,
      messagesWithText: 2,
      addedByLocal: 1,
      cpuMs: 3,
      estimatedReplacedMs: 0,
      directModelTokens: 0,
      synthesisTokens: 0,
      unknownAttempts: 0,
    });
    voice.transcribe.mockResolvedValueOnce({ kind: 'failed', cpuMs: 5 });
    const failed = submitVoice(app);
    await until(() => expect(row(app, failed)?.state).toBe('failed'));
    const oldRequest = submitVoice(app, undefined, '[club314|Пенёк]');
    await app.trace(oldRequest, 5000);
    app.replay(oldRequest);
    await app.emptyPoll();
    expect(accounting()).toMatchObject({
      platformMs: 2000,
      localMs: 4000,
      failedMs: 2000,
      messagesWithText: 3,
      addedByLocal: 2,
      cpuMs: 11,
      estimatedReplacedMs: 2000,
      directModelTokens: 2,
      synthesisTokens: 34,
    });
    expect(app.db.prepare('SELECT count(*) FROM speech_usage').pluck().get()).toBe(1);
    expect(
      app.db
        .prepare("SELECT count(*) FROM token_budget_attempts WHERE purpose='direct'")
        .pluck()
        .get(),
    ).toBe(2);
    voice.transcribe.mockResolvedValueOnce({
      kind: 'transcript',
      text: 'Пенёк, что будет завтра?',
    });
    const newRequest = submitVoice(app);
    await app.trace(newRequest, 5000);
    expect(accounting()).toMatchObject({ localMs: 6000, estimatedReplacedMs: 2000 });
  } finally {
    await app.close();
  }
}, 15000);
