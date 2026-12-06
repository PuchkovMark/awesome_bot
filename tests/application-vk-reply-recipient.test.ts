import { expect, test } from 'vitest';
import type { LlmToolCall } from '../src/llm/types';
import { answer, fixture, mention, chat } from './helpers/application-response-fixture';

const call = (name: string, args: unknown, id = name): LlmToolCall => ({
  id,
  name,
  arguments: JSON.stringify(args),
});
const calls = (...calls: LlmToolCall[]) => ({
  kind: 'tool_calls' as const,
  calls,
  text: null,
  usage: { input: 1, output: 1 },
});

test.each(['Скажи Максиму, что встреча в шесть', 'Кто спрашивал про встречу? Ответь ему'])(
  'выбор видимой реплики: %s',
  async (question) => {
    const f = await fixture();
    try {
      const target = f.submit('Во сколько встреча?', 42);
      await f.journaled(target);
      f.complete.mockImplementationOnce(async (req) => {
        expect(req.tools?.map((t) => t.name)).toContain('respond_to');
        return calls(
          call('respond_to', { kind: 'message', ref: 'history1', text: 'Встреча в шесть.' }),
        );
      });
      const id = f.submit(mention + ' ' + question);
      expect((await f.trace(id)).payload.publication.status).toBe('delivered');
      expect(f.sends).toHaveLength(1);
      expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(target);
      expect(
        (await f.storage.messages.list(f.scope, { limit: 20 })).find(
          (m) => m.text === 'Встреча в шесть.',
        )?.replyToMessageId,
      ).toBe(String(target));
    } finally {
      await f.close();
    }
  },
);

test('поиск старой реплики с выбором на компактном финальном шаге', async () => {
  const f = await fixture();
  try {
    const target = f.submit('Во сколько встреча?', 42);
    await f.journaled(target);
    for (let i = 0; i < 25; i++)
      await f.storage.messages.append(f.scope, {
        chatId: chat,
        userId: 'vk:41',
        role: 'user',
        authorName: 'Саша',
        text: 'Другая тема '.repeat(110),
        messageId: 'filler' + i,
        timestamp: f.start,
      });
    f.complete
      .mockImplementationOnce(async (req) => {
        expect(JSON.stringify(req.messages)).not.toContain('Во сколько встреча?');
        return calls(
          call('run_code', {
            code: 'return (await callTool("history_search",{query:"Во сколько встреча?"})).messages[0]',
            finish: true,
          }),
        );
      })
      .mockImplementationOnce(async (req) => {
        expect(req.tools?.map((t) => t.name)).toEqual(['respond_to']);
        const { evidence } = JSON.parse(req.messages[0]!.text!);
        return calls(
          call('respond_to', { kind: 'message', ref: evidence[0].ref, text: 'В шесть.' }),
        );
      });
    const id = f.submit(mention + ' Ответь на вопрос о встрече');
    const trace = await f.trace(id);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(target);
    expect(f.complete).toHaveBeenCalledTimes(2);
  } finally {
    await f.close();
  }
});

test('выдуманный адресат не меняет получателя ответа', async () => {
  const f = await fixture();
  try {
    f.complete
      .mockResolvedValueOnce(
        calls(call('respond_to', { kind: 'message', ref: '9999', text: 'Не отправлять' })),
      )
      .mockResolvedValueOnce({ ...answer, text: 'Уточни, кому передать сообщение?' });
    const id = f.submit(mention + ' Ответь Максиму');
    await f.published(id);
    expect(f.sends.map((s) => s.text)).toEqual(['Уточни, кому передать сообщение?']);
  } finally {
    await f.close();
  }
});

test.each(['есть', 'вышел', 'исчезла реплика'] as const)(
  'упоминание проверенного участника и изменение цели: %s',
  async (state) => {
    const f = await fixture({ greetings: { members: [41, 42] } });
    try {
      const target = f.submit('Куда идти?', 42);
      await f.journaled(target);
      const body = 'Идём в парк. @all [id777|Ира]';
      f.complete.mockImplementationOnce(async () => {
        if (state === 'вышел') f.setMembers([41]);
        if (state === 'исчезла реплика') f.hideVkMessage(target);
        return calls(
          call('respond_to', {
            kind: state === 'исчезла реплика' ? 'message' : 'participant',
            ref: state === 'исчезла реплика' ? 'history1' : 'mention1',
            text: body,
          }),
        );
      });
      const id = f.submit(mention + ' Передай [id42|Максим] дословно: ' + body);
      const trace = await f.trace(id, 5500);
      expect(trace.payload.publication).toMatchObject({
        status: 'delivered',
        addressing:
          state === 'вышел'
            ? 'clarification'
            : state === 'исчезла реплика'
              ? 'fallback_mention'
              : 'mention',
      });
      if (state === 'вышел') {
        expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(id);
        expect(f.sends.at(-1)?.text).toMatch(/подтвердить адресата/);
      } else {
        const notified = f.sends.filter((s) => s.disableMentions === 0);
        expect(notified).toHaveLength(1);
        expect(notified[0]?.text).toMatch(/^\[id42\|[^\]]+\]$/u);
        expect(f.sends.at(-1)).toMatchObject({ text: body, disableMentions: 1 });
      }
    } finally {
      await f.close();
    }
  },
);
