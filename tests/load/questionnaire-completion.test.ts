import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { fixture, until, peer } from '../helpers/application-response-fixture';
import { recordQueueLoad, summarizeDurations } from '../helpers/queue-load-fixture';

function distribution(values: number[]) {
  return { ...summarizeDurations(values), maxMs: Math.max(...values), count: values.length };
}

test('задержка модели не закрывает приём анкет и независимой беседы', async () => {
  const app = await fixture({
    active: true,
    greetings: { members: [41, 42, 73] },
  });
  const blocked = Promise.withResolvers<void>();
  const loop = monitorEventLoopDelay({ resolution: 10 });
  const received: number[] = [],
    queued: number[] = [],
    model: number[] = [],
    saved: number[] = [];
  const starts = new Map<string, number>(),
    replies = new Map<string, number>();
  const count = (state: string) =>
    app.db.prepare('SELECT count(*) FROM questionnaire_progress WHERE state=?').pluck().get(state);
  try {
    await app.connectGroup(peer + 1);
    app.name(41, 'Саша', 'Иванов');
    app.name(42, 'Саша', 'Иванов');
    app.at(1000);
    app.submit('/анкета', 41);
    app.submit('/анкета', 42);
    await until(() => expect(count('active')).toBe(2));
    app.complete.mockImplementation(async (request) => {
      const { questions, answer } = JSON.parse(request.messages[0]!.text!) as {
        questions: { position: number }[];
        answer: string;
      };
      const name = answer.includes('Ира') ? 'Ира' : 'Саша';
      const start = performance.now();
      queued.push(start - starts.get(name)!);
      if (name === 'Ира') await blocked.promise;
      await pause(20);
      model.push(performance.now() - start);
      replies.set(name, performance.now());
      return {
        kind: 'complete',
        text: JSON.stringify(
          Object.fromEntries(
            questions.map(({ position }) => [position, position === 2 ? name : null]),
          ),
        ),
        usage: { input: 40, output: 20 },
      };
    });
    loop.enable();
    async function submit(name: string, user: number) {
      const start = performance.now();
      starts.set(name, start);
      const id = app.submit(
        'Пенёк, ' + ['—', name, ...Array<string>(14).fill('—')].join('\n'),
        user,
      );
      await app.journaled(id);
      received.push(performance.now() - start);
      return id;
    }
    app.at(3000);
    const first = await submit('Ира', 41);
    await until(() => expect(app.complete).toHaveBeenCalledTimes(1));
    app.at(4000);
    const second = await submit('Саша', 42);
    await until(() => expect(count('processing')).toBe(2));
    app.submit('/анкета', 41, undefined, peer + 1);
    await until(() => expect(count('active')).toBe(1));
    await pause(1500);
    const started = app.complete.mock.calls.length;
    blocked.resolve();
    await Promise.all(
      (
        [
          [first, 'Ира'],
          [second, 'Саша'],
        ] as const
      ).map(async ([id, name]) => {
        await app.published(id);
        saved.push(performance.now() - replies.get(name)!);
      }),
    );
    loop.disable();
    await recordQueueLoad({
      questionnaires: true,
      started,
      receive: distribution(received),
      wait: distribution(queued),
      model: distribution(model),
      afterModel: distribution(saved),
      eventLoop: {
        medianMs: loop.percentile(50) / 1e6,
        p95Ms: loop.percentile(95) / 1e6,
        maxMs: loop.max / 1e6,
      },
    });
    expect(count('completed')).toBe(2);
    expect(
      app.db
        .prepare(
          "SELECT user_id,value FROM profile_facts WHERE source_kind='self' ORDER BY user_id",
        )
        .all(),
    ).toEqual([
      { user_id: 'vk:41', value: 'Ира' },
      { user_id: 'vk:42', value: 'Саша' },
    ]);
    expect(app.sends.some((row) => row.text.includes('Пенёк недоступен'))).toBe(false);
    expect(started).toBe(1);
  } finally {
    loop.disable();
    blocked.resolve();
    await app.close();
  }
});
