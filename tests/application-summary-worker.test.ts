import { expect, test } from 'vitest';
import { fixture, until, chat, answer } from './helpers/application-response-fixture';
import { vkPollPages } from './helpers/vk-poll-pages';
test('воркер приложения заполняет сводки в SQLite, после перезапуска использует готовые фрагменты', async () => {
  const f = await fixture({ summaryIntervalMs: 30, summaryFragmentSize: 2 });
  try {
    f.complete.mockResolvedValue({ ...answer, text: 'Ира принесёт ключ.' });
    await f.storage.messages.append(f.scope, {
      chatId: chat,
      role: 'user',
      messageId: 'old-1',
      userId: 'vk:41',
      authorName: 'Ира',
      text: 'Принесу ключ.',
      timestamp: f.start - 86_400_000,
    });
    await until(() =>
      expect(
        f.db
          .prepare("SELECT count(*) FROM chat_summaries WHERE level='rolling' AND text IS NOT NULL")
          .pluck()
          .get(),
      ).toBe(1),
    );
    const count = f.complete.mock.calls.length;
    expect(count).toBe(1);
    expect(f.sends).toHaveLength(0);
    await f.restart(true);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(f.complete.mock.calls.length).toBe(count);
  } finally {
    await f.close();
  }
});

test('после двух обрывов фон завершает следующий день, прямой запрос закрывает пропуск в недельном итоге', async () => {
  const f = await fixture({
    summaryIntervalMs: 50,
    summaryFragmentSize: 1,
    transport: vkPollPages().transport,
  });
  try {
    let failures = 0;
    f.complete.mockImplementation(async (request) => {
      if (request.messages[0]!.text!.includes('Раннее решение') && failures < 2) {
        failures++;
        return { kind: 'empty', usage: { input: 45, output: request.maxOutputTokens } };
      }
      return { ...answer, text: 'Ира принесёт ключ.' };
    });
    for (const [daysAgo, text] of [
      [2, 'Раннее решение'],
      [1, 'Позднее решение'],
      [1, '👍'],
    ] as const) {
      await f.storage.messages.append(f.scope, {
        chatId: chat,
        role: 'user',
        messageId: text,
        userId: 'vk:41',
        authorName: 'Ира',
        text,
        timestamp: f.start - daysAgo * 86400000,
      });
    }
    const db = f.db;
    const ready = (level: string) =>
      db
        .prepare(
          'SELECT source_count FROM chat_summaries WHERE level=? AND text IS NOT NULL ORDER BY starts_at',
        )
        .pluck()
        .all(level);
    await until(() => expect(ready('day')).toEqual([2]));
    expect(
      db.prepare('SELECT retry_after FROM chat_summaries WHERE retry_after>0').pluck().all(),
    ).toEqual([f.start + 3600000]);
    expect(ready('rolling')).toEqual([]);
    expect(
      db
        .prepare(
          "SELECT count(*) FROM chat_summary_parts p JOIN chat_summaries d ON d.id=p.parent WHERE d.level='day'",
        )
        .pluck()
        .get(),
    ).toBe(2);
    await f.restart();
    await new Promise((resolve) => setTimeout(resolve, 130));
    expect(
      db.prepare('SELECT retry_after FROM chat_summaries WHERE retry_after>0').pluck().all(),
    ).toEqual([f.start + 3600000]);
    expect(f.complete).toHaveBeenCalledTimes(3);
    await f.trace(f.submit('[club314|Пенёк] Что обсуждали 21 ноября?'));
    await until(() => expect(ready('rolling')).toEqual([3]));
    expect(ready('day')).toEqual([1, 2]);
    expect(
      db.prepare('SELECT count(*) FROM chat_summaries WHERE retry_after>0').pluck().get(),
    ).toBe(0);
  } finally {
    await f.close();
  }
});
