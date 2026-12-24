import { expect, test } from 'vitest';
import { answer, fixture, until } from './helpers/application-response-fixture';

test('в личке запрос обрабатывается до квитанции приветствия и не повторяется после перезапуска', async () => {
  const app = await fixture();
  const held = app.holdReceipt((text) => text.startsWith('Привет, я Пенёк!'));
  try {
    const id = app.submit('Который час?', 41, undefined, 41);
    await held.entered;
    await until(() => expect(app.complete).toHaveBeenCalledOnce());
    held.release();
    await until(() =>
      expect(app.sends.filter((s) => s.peer_id === 41).map((s) => s.text)).toEqual([answer.text]),
    );
    await app.restart(true);
    app.replay(id);
    app.submit('А завтра?', 41, undefined, 41);
    await until(() => expect(app.sends.filter((s) => s.peer_id === 41)).toHaveLength(2));
    expect(app.introductions.filter((s) => s.peer_id === 41)).toHaveLength(1);
    expect(app.complete).toHaveBeenCalledTimes(2);
  } finally {
    held.release();
    await app.close();
  }
}, 20000);
