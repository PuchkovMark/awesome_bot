import { fixture, mention, answer } from './helpers/application-response-fixture';
import { post, distract, hide } from './helpers/group-decisions';
import { decisionReader } from '../src/storage/context-reader';
import { findDiscussion, discussionQuery } from '../src/app/discussion-recall';
import { test, expect, vi } from 'vitest';
import { recallCases, recallSummary, type RecallResult } from '../src/evals/discussion-recall';
import { runDialogue } from '../src/evals/runner';

test('30 новых разговоров без карточки и цитаты, отдельная проверка маршрута', async () => {
  const rows: RecallResult[] = [];
  for (const { scene, key } of recallCases) {
    expect(scene.topic).toBe('none');
    expect(scene.input.replyToMessageId).toBeUndefined();
    let first: string[] | undefined;
    let selected: { text: string; branch?: string }[] | undefined;
    const result = await runDialogue(scene, {
      client: {
        async complete(request) {
          const data = JSON.parse(request.messages[0]!.text!);
          selected ??= data.topicEvidence?.statements ?? [];
          first ??= [...(data.topicEvidence?.statements ?? []), ...(data.history ?? [])].map(
            (r) => r.text,
          );
          return { kind: 'complete', text: 'Проверка доставки.', usage: { input: 0, output: 0 } };
        },
      },
    });
    const cafe = selected?.find((r) => r.text.startsWith('Кафе «'));
    if (cafe) expect(cafe.branch).toBeDefined();
    rows.push({
      id: scene.id,
      full: key.sources.every((s) => first?.includes(s)),
      mixed:
        selected?.some(
          (other) =>
            other.text.startsWith('Кафе «') &&
            selected?.some((r) => r.branch === other.branch && key.sources.includes(r.text)),
        ) ?? false,
      run: result.dialogue,
    });
  }
  const summary = recallSummary(rows);
  expect(summary).toMatchObject({
    total: 30,
    delivered: 30,
    wrongRecipient: 0,
    correct: 0,
    full: 30,
    mixed: 0,
    medianCalls: 1,
  });
  const one = rows[0]!;
  const bad = { ...one, correct: true, run: { ...one.run!, recipient: 'other' as const } };
  expect(recallSummary([bad])).toMatchObject({ total: 30, wrongRecipient: 1, correct: 0 });
  expect(recallSummary([])).toMatchObject({ total: 30, correct: 0 });
}, 180000);

test('соседи своего чата, обрыв, два одноимённых дела и вчерашние сутки', async () => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    const first = await post(f, 'one', 'Обсуждаем «Барс»', 42, undefined, 'Саша');
    const last = await post(f, 'reply', 'Окончательно: в понедельник.', 43, 'one', 'Саша');
    const rival = await post(f, 'rival', 'Обсуждаем «Барс» на юге.', 45);
    const other = await post(f, 'noise', 'Да, решили', 44);
    const question = await post(f, 'current', 'Что решили про «Барс»?');
    f.db
      .prepare('UPDATE messages SET timestamp=timestamp-86400000 WHERE id IN (?,?)')
      .run(first, last);
    const current = (await f.storage.contextMessages.get(f.scope, question))!;
    const query = discussionQuery(current, 'Europe/Moscow')!;
    const hybrid = vi.fn(async () => {
      throw Error('Не нужен при точном совпадении');
    });
    const result = await findDiscussion(f.storage, f.scope, question, query, () => true, hybrid);
    expect(hybrid).not.toHaveBeenCalled();
    expect(result?.evidence.rows.map((r) => r.id)).toEqual([first, last, rival]);
    expect(result?.evidence.rows.at(0)?.branch).not.toBe(result?.evidence.rows.at(-1)?.branch);
    const reader = decisionReader(f.db, f.scope, question);
    expect(reader.neighbors(rival).map((r) => r.id)).toEqual([first, last, other]);
    const next = { ...current, id: question + 1, text: 'Я про вчера' };
    const yesterday = discussionQuery(next, 'Europe/Moscow', current)!;
    const one = await findDiscussion(f.storage, f.scope, next.id, yesterday, () => true);
    expect(one?.evidence.rows.map((r) => r.id)).toEqual([first, last]);
    expect(discussionQuery(next, 'Europe/Moscow', { ...current, userId: 'vk:77' })).toBeUndefined();
    const missing = await findDiscussion(
      f.storage,
      f.scope,
      question,
      { ...query, subject: 'Ничего' },
      () => true,
      async () => ({ coverage: 'partial', found: 0, hits: [], current: () => true }),
    );
    expect(missing?.evidence.incomplete).toBe(true);
    expect(missing?.coverage).toBe('partial');
    expect(
      (
        await findDiscussion(
          f.storage,
          f.scope,
          question,
          { ...query, subject: 'Ничего' },
          () => true,
          async () => ({ coverage: 'complete', found: 0, hits: [], current: () => true }),
        )
      )?.evidence.incomplete,
    ).toBe(false);
    const revoked = await findDiscussion(
      f.storage,
      f.scope,
      question,
      { ...query, subject: 'Ничего' },
      () => true,
      async () => ({ coverage: 'complete', found: 0, hits: [], current: () => false }),
    );
    expect(revoked).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('повтор вопроса не заслоняет источник из смыслового поиска', async () => {
  const f = await fixture();
  try {
    const fact = await post(f, 'archive', 'Идём на пикник в сосновый бор.');
    const repeat = await post(f, 'repeat', 'Что решили про «отдых на поляне»?');
    const input = await post(f, 'current', 'Что решили про «отдых на поляне»?');
    const current = (await f.storage.contextMessages.get(f.scope, input))!;
    const query = discussionQuery(current, 'UTC')!;
    const hits = await Promise.all(
      [repeat, fact].map(async (id) => ({
        message: { ...(await f.storage.contextMessages.get(f.scope, id))!, truncated: false },
        replies: [],
        replyCount: 0,
      })),
    );
    const result = await findDiscussion(
      f.storage,
      f.scope,
      input,
      query,
      () => true,
      async () => ({ hits, found: 2, coverage: 'partial', current: () => true }),
    );
    expect(result?.evidence.rows.map((row) => row.id)).toEqual([fact]);
    expect(result?.evidence.incomplete).toBe(true);
  } finally {
    await f.close();
  }
});

test.each([
  'номер вне выдачи',
  'показанный номер',
  'отзыв',
  'смена автора',
  'изменение текста',
] as const)(
  'после поиска проверяем только показанные основания — %s',
  async (change) => {
    const f = await fixture({
      modelContextTokens: 32768,
      historyEncoder: {
        async encode() {
          throw Error('history_model_unavailable');
        },
      },
    });
    try {
      for (let i = 0; i < 6; i++) await post(f, 'p' + i, 'Пикник у пруда ' + i, 50 + i);
      distract(f);
      f.complete.mockImplementationOnce(async () => {
        if (change === 'номер вне выдачи' || change === 'показанный номер')
          f.db
            .prepare(
              'UPDATE chat_author_labels SET author_number=900 WHERE chat_id=? AND user_id=?',
            )
            .run(f.scope.chatId, change === 'номер вне выдачи' ? 'vk:50' : 'vk:55');
        if (change === 'смена автора')
          f.db
            .prepare(
              "UPDATE messages SET user_id='vk:95' WHERE chat_id=? AND platform_message_id='p5'",
            )
            .run(f.scope.chatId);
        if (change === 'изменение текста')
          f.db
            .prepare(
              "UPDATE messages SET text='Теперь у реки' WHERE chat_id=? AND platform_message_id='p5'",
            )
            .run(f.scope.chatId);
        if (change === 'отзыв')
          hide(
            f,
            Number(
              f.db
                .prepare("SELECT id FROM messages WHERE chat_id=? AND platform_message_id='p5'")
                .pluck()
                .get(f.scope.chatId),
            ),
          );
        return { ...answer, text: 'У пруда.' };
      });
      const id = f.submit(mention + ' Что решили про «пикник и джаз»?', 47);
      const trace = await f.trace(id, 12000);
      const input = JSON.parse(f.complete.mock.calls[0]![0].messages[0]!.text!);
      const statements = JSON.stringify(input.topicEvidence);
      if (change.includes('номер'))
        expect(
          f.db
            .prepare('SELECT user_id FROM chat_author_labels WHERE chat_id=? AND author_number=900')
            .pluck()
            .get(f.scope.chatId),
        ).toBe(change === 'номер вне выдачи' ? 'vk:50' : 'vk:55');
      expect(statements).toContain('Пикник у пруда 5');
      expect(statements).not.toContain('Пикник у пруда 0');
      expect(statements).not.toContain('vk:');
      expect(trace.payload.publication.status === 'delivered').toBe(change === 'номер вне выдачи');
      expect(f.sends.map((s) => s.text)).toEqual(change === 'номер вне выдачи' ? ['У пруда.'] : []);
    } finally {
      await f.close();
    }
  },
  20000,
);
