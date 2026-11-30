import { expect, test } from 'vitest';
import { estimateRequestInput } from '../src/core/context/budget';
import { answer, fixture, mention, until } from './helpers/application-response-fixture';
const turn = (args: object) => ({
  kind: 'tool_calls' as const,
  text: null,
  calls: [{ name: 'respond_topic', id: 'turn', arguments: JSON.stringify(args) }],
  usage: answer.usage,
});
const start = {
  title: 'Карты',
  answer: 'Играем.',
  changes: [
    { key: 'девятка', before: '', value: 'на столе' },
    { key: 'валет', before: '', value: 'в отбое', speaker: 'bot' },
  ],
};
test('прямые реплики переживают перезапуск и переключение темы; запрос зрителя сохраняет положение', async () => {
  const f = await fixture({ threshold: 20, limit: 20, modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    const id = f.submit(mention + ' Сыграем в карты? Девятка на столе.');
    expect((await f.trace(id)).payload.publication.status).toBe('delivered');
    expect(f.sends.at(-1)?.text).toBe('Играем.');
    expect(f.complete).toHaveBeenCalledOnce();
    const anchor = f.sends.at(-1)!;
    expect(f.db.prepare('SELECT key FROM topic_facts ORDER BY key').pluck().all()).toEqual([
      '@title',
      'валет',
      'девятка',
    ]);
    f.complete.mockResolvedValueOnce(answer);
    const other = f.submit(mention + ' Во сколько встреча?', 92);
    await f.trace(other);
    const data = JSON.parse(f.complete.mock.calls.at(-1)![0].messages[0]!.text!);
    expect(data.conversationTopics).toEqual([{ topic: 1, revision: 2, title: 'Карты' }]);
    await f.restart(true);
    const parent = { ...anchor, from_id: 41, conversation_message_id: id };
    const silent = f.submit('Девятка ушла в отбой.', 41, parent);
    await f.journaled(silent);
    const silentParent = {
      ...parent,
      conversation_message_id: silent,
      text: 'Девятка ушла в отбой.',
    };
    f.complete.mockResolvedValueOnce({ ...answer, text: 'Эта карта в отбое.' });
    const last = f.submit(mention + ' Чем ты побил девятку?', 92, silentParent);
    await f.trace(last);
    const req = f.complete.mock.calls.at(-1)![0];
    expect(JSON.parse(req.messages[0]!.text!).conversationTopics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'Девятка ушла в отбой.' }),
        expect.objectContaining({ key: 'валет', value: 'в отбое' }),
      ]),
    );
    expect(estimateRequestInput(req) + req.maxOutputTokens).toBeLessThanOrEqual(32000);
    expect(f.db.prepare('SELECT revision FROM conversation_topics').pluck().get()).toBe(2);
  } finally {
    await f.close();
  }
});
test('потеря квитанции сохраняет входящий факт, собственный ход остаётся неподтверждённым', async () => {
  const f = await fixture({ modelContextTokens: 32000 });
  try {
    f.failSend((text) => (text === start.answer ? 'unknown' : undefined));
    f.complete.mockResolvedValueOnce(turn(start));
    const trace = await f.trace(f.submit(mention + ' Сыграем?'));
    expect(trace.payload.publication.status).not.toBe('delivered');
    expect(f.db.prepare('SELECT key FROM topic_facts ORDER BY key').pluck().all()).toEqual([
      '@title',
      'девятка',
    ]);
  } finally {
    await f.close();
  }
});

test.each(['участник', 'администратор'])(
  'удаление общей темы через обычное обращение — %s',
  async (who) => {
    const f = await fixture({ threshold: 20, limit: 20, modelContextTokens: 32000 });
    try {
      f.complete.mockResolvedValueOnce(turn(start));
      await f.trace(f.submit(mention + ' Играем.'));
      const act = async (actor: number, action: string, revision: number) => {
        f.complete.mockResolvedValueOnce(
          turn({
            topic: 1,
            revision,
            action,
            ...(action === 'forget' && { quote: 'Забудь партию' }),
            answer: 'Принято.',
          }),
        );
        const trace = await f.trace(
          f.submit(
            mention + (action === 'forget' ? ' Забудь партию.' : ' Я присоединяюсь к партии.'),
            actor,
          ),
        );
        expect(trace.payload.publication.status).toBe('delivered');
        return f.sends.at(-1)!.text;
      };
      expect(await act(98, 'forget', 2)).toContain('участник');
      expect(await act(98, 'forget', 2)).toContain('участник');
      expect(await act(42, 'update', 2)).toBe('Принято.');
      if (who === 'администратор')
        await f.storage.authorization.transaction(f.scope, (tx) =>
          tx.grant({ userId: 'vk:89', basis: 'explicit', grantedAt: f.start, grantedBy: 'vk:73' }),
        );
      expect(await act(who === 'администратор' ? 89 : 42, 'forget', 3)).toBe('Забыл эту тему.');
      expect(f.db.prepare('SELECT count(*) FROM topic_facts').pluck().get()).toBe(0);
    } finally {
      await f.close();
    }
  },
);

test('после отзыва источника во время ожидания публикации ответ с памятью подавляется', async () => {
  const f = await fixture({ hold: true, modelContextTokens: 32000 });
  try {
    f.complete.mockResolvedValueOnce(turn(start));
    const id = f.submit(mention + ' Начнём партию.');
    await until(() => expect(f.holds).toHaveLength(1));
    f.holds[0]!.release();
    await f.trace(id);
    f.complete.mockResolvedValueOnce({ ...answer, text: 'Валет в отбое.' });
    const next = f.submit(mention + ' Где валет?', 41, f.sends.at(-1));
    await until(() => expect(f.holds).toHaveLength(2));
    f.db
      .prepare("UPDATE messages SET text='исправлено' WHERE platform_message_id=? AND chat_id=?")
      .run(String(id), f.scope.chatId);
    f.holds[1]!.release();
    expect((await f.trace(next)).payload.publication.status).toBe('suppressed');
    expect(f.sends.map((r) => r.text)).not.toContain('Валет в отбое.');
  } finally {
    await f.close();
  }
});
