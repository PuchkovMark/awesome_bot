import { expect, test } from 'vitest';
import { chatControlStore } from '../src/storage/chat-control-store';
import { toolCall } from './helpers/application-chat-actions';
import { answer, fixture, mention, until } from './helpers/application-response-fixture';

type App = Awaited<ReturnType<typeof fixture>>;
const pause = 'pause_initiative';
const state = (app: App) => chatControlStore(app.storage).read(app.scope);
const duration = 15 * 60_000;

function requestPause(app: App) {
  app.complete
    .mockResolvedValueOnce(toolCall('find_tools', { query: pause }))
    .mockResolvedValueOnce(toolCall(pause));
}
test.each(['упоминание', 'имя', 'ответ'])('Просьба дать поговорить, %s', async (how) => {
  const app = await fixture({ active: true, modelContextTokens: 32768 });
  try {
    app.at(1000);
    const text =
      how === 'имя'
        ? 'Пенёк, дай нам немного поговорить самим'
        : how === 'ответ'
          ? 'сделай перерыв на четверть часа'
          : mention + ' пока не встревай, пожалуйста';
    if (how === 'ответ') await app.trace(app.submit(mention + ' привет'));
    if (how === 'имя') app.assess.mockResolvedValueOnce({ ...answer, text: 'ответить' });
    const parent = how === 'ответ' ? app.sends.at(-1) : undefined;
    requestPause(app);
    const id = app.submit(text, 41, parent);
    const trace = await app.trace(id);
    const untilTime = app.start + 1000 + duration;
    expect(
      state(app),
      JSON.stringify([trace.payload.tools, app.sends.map((s) => s.text)]),
    ).toMatchObject({
      pausedUntil: untilTime,
      nextParticipantPause: untilTime + duration,
    });
    expect(app.sends.at(-1)?.text).toContain('на паузе');
    app.at(4000);
    const again = app.submit('/помолчи', 42);
    await app.journaled(again);
    app.replay(id);
    app.at(6500);
    app.complete.mockResolvedValueOnce(answer);
    await app.trace(app.submit(mention + ' а мне ещё ответишь?'));
    expect(state(app).pausedUntil).toBe(untilTime);
    expect(app.sends.at(-1)?.text).toContain(answer.text);
  } finally {
    await app.close();
  }
});
test('Общий срок для команды и просьбы. Команда не зависит от модели', async () => {
  const app = await fixture({ active: true, modelContextTokens: 32768 });
  try {
    app.at(1000);
    app.submit('/помолчи');
    const initial = app.start + 1000 + duration;
    await until(() => expect(state(app).pausedUntil).toBe(initial));
    expect(app.complete).not.toHaveBeenCalled();
    app.at(5000);
    requestPause(app);
    app.complete.mockResolvedValueOnce({ ...answer, text: 'Уже сделал паузу.' });
    await app.trace(app.submit(mention + ' помолчи пока', 42));
    expect(state(app).pausedUntil).toBe(initial);
    app.complete.mockReset();
    app.at(1000 + duration * 2);
    requestPause(app);
    const last = await app.trace(app.submit(mention + ' дай нам поговорить без тебя', 42));
    expect(
      state(app).pausedUntil,
      JSON.stringify([last.payload.tools, app.sends.map((m) => m.text)]),
    ).toBe(initial + duration * 2);
  } finally {
    await app.close();
  }
});
test('Обсуждение, отрицание и обращение к другому участнику не включают паузу', async () => {
  const app = await fixture({ active: true, modelContextTokens: 32768 });
  try {
    app.at(1000);
    for (const text of ['помолчи', 'Ваня, помолчи минутку']) await app.journaled(app.submit(text));
    for (const text of [
      'не надо молчать',
      'что означает «/помолчи»?',
      'он попросил тебя помолчать вчера?',
    ]) {
      app.complete.mockResolvedValueOnce(answer);
      await app.trace(app.submit(mention + ' ' + text));
      expect(state(app).pausedUntil).toBeNull();
    }
  } finally {
    await app.close();
  }
});
test.each([false, true])(
  'Пауза не принимает длительность и недоступна вне активной группы, active=%s',
  async (active) => {
    const app = await fixture({ active });
    try {
      app.at(1000);
      app.complete
        .mockResolvedValueOnce(toolCall('find_tools', { query: pause }))
        .mockResolvedValueOnce(toolCall(pause, active ? { minutes: 120 } : {}))
        .mockResolvedValueOnce(answer);
      const id = app.submit(mention + ' помолчи 2 часа');
      await app.trace(id);
      expect(state(app).pausedUntil).toBeNull();
      expect(!!app.complete.mock.calls[1]?.[0].tools?.some((t) => t.name === pause)).toBe(active);
    } finally {
      await app.close();
    }
  },
);
