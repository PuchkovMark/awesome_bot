import { expect } from 'vitest';
import { answer, chat, peer, type fixture } from './application-response-fixture';

export const nameQuestions = [
  { text: 'Пенёк, где встречаемся завтра?' },
  { text: 'Где встречаемся завтра, Пенек?' },
  { text: 'Где, Пенёк, встречаемся завтра?' },
  { text: 'пенек где встречаемся завтра' },
  { text: 'Пенёк, во сколько выходим?' },
  { text: 'Когда, Пенёк, выходим?', forwarded: true },
];

export async function checkNameReplay(
  app: Awaited<ReturnType<typeof fixture>>,
  { text, forwarded }: (typeof nameQuestions)[number],
  index: number,
) {
  const id = app.submit(text, 41, undefined, peer, forwarded);
  await app.published(id);
  const trace = await app.trace(id);
  expect(trace.payload).toMatchObject({
    route: { kind: 'name', mode: 'normal' },
    model: { invoked: 'yes' },
    publication: { status: 'delivered' },
  });
  const replies = () =>
    app.sends.filter((message) => message.reply_message?.conversation_message_id === id);
  expect(replies()).toEqual([
    expect.objectContaining({
      peer_id: peer,
      text: answer.text,
      reply_message: expect.objectContaining({
        peer_id: peer,
        conversation_message_id: id,
        from_id: 41,
      }),
    }),
  ]);
  expect(app.callsWithoutProfileUpdates()).toHaveLength(index + 1);

  app.replay(id);
  await app.journaled(app.submit('Отмечу это в расписании.'));
  const inputs = (await app.storage.messages.list(app.scope, { limit: 100 })).filter(
    (row) => row.messageId === String(id),
  );
  expect(inputs).toEqual([
    expect.objectContaining({ chatId: chat, role: 'user', userId: 'vk:41', text }),
  ]);
  expect(replies()).toHaveLength(1);
  expect(app.callsWithoutProfileUpdates()).toHaveLength(index + 1);
}
