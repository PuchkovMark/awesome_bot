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

test.each(['Скажи Максиму, что встреча в шесть', 'Время уже известно. Встреча в шесть.'])(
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
        expect(f.sends).toHaveLength(1);
        expect(f.sends[0]?.disableMentions).toBe(1);
        expect(f.sends[0]?.text).toMatch(/^\[id42\|[^\]]+\], /u);
        expect(f.sends[0]?.text.endsWith(body)).toBe(true);
      }
    } finally {
      await f.close();
    }
  },
);

test('при неизвестном результате VK выбранный ответ не дублируется', async () => {
  const f = await fixture({ greetings: { members: [41, 42] } });
  try {
    const id = f.submit('Какой адрес?', 42);
    await f.journaled(id);
    f.failSend((text) => (text === 'Северные ворота.' ? 'unknownAfterDelivery' : undefined));
    f.complete.mockResolvedValueOnce(
      calls(call('respond_to', { kind: 'message', ref: 'history1', text: 'Северные ворота.' })),
    );
    const request = f.submit(mention + ' Передай: Северные ворота.');
    expect((await f.trace(request)).payload.publication).toMatchObject({
      status: 'unknown',
      addressing: 'reply',
    });
    expect(f.sends).toHaveLength(1);
    expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
  } finally {
    await f.close();
  }
});

test('исчезновение цели во время второй проверки VK допускает одну отметку до отправки', async () => {
  const f = await fixture({ greetings: { members: [41, 42] } });
  try {
    const id = f.submit('Во сколько?', 42);
    await f.journaled(id);
    let lookups = 0;
    const wait = f.holdRequest(
      (method, params) =>
        method === 'messages.getByConversationMessageId' &&
        String(params.conversation_message_ids) === String(id) &&
        ++lookups === 2,
    );
    f.complete.mockResolvedValueOnce(
      calls(call('respond_to', { kind: 'message', ref: 'history1', text: 'Приду в шесть.' })),
    );
    const request = f.submit(mention + ' Передай: Приду в шесть.');
    await wait.entered;
    f.hideVkMessage(id);
    wait.release();
    expect((await f.trace(request)).payload.publication).toMatchObject({
      status: 'delivered',
      addressing: 'fallback_mention',
    });
    expect(f.sends.filter((s) => s.disableMentions === 0)).toHaveLength(1);
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('при тёзках поиск не разрешает упоминание по первой строке', async () => {
  const f = await fixture({ modelContextTokens: 32768, greetings: { members: [41, 42, 73] } });
  try {
    for (const user of [42, 73]) {
      f.name(user, 'Максим', 'Иванов');
      await f.journaled(f.submit('Добрый день.', user));
    }
    f.complete
      .mockResolvedValueOnce(
        calls(
          call('run_code', {
            code: 'return await callTool("participant_search",{query:"Максим"})',
          }),
        ),
      )
      .mockImplementationOnce(async (req) => {
        const result = JSON.parse(req.messages.find((m) => m.role === 'tool')!.text!);
        expect(result.clarify).toBeTruthy();
        return calls(
          call('respond_to', {
            kind: 'participant',
            ref: result.participants[0].ref,
            text: 'Привет!',
          }),
        );
      })
      .mockImplementationOnce(async (req) => {
        expect(req.messages.at(-1)?.text).toContain('Уточни адресата');
        return { ...answer, text: 'Которому Максиму? Отметь его в сообщении.' };
      });
    const id = f.submit(mention + ' Передай Максиму привет');
    await f.published(id);
    expect(f.sends.at(-1)?.text).toContain('Которому Максиму');
    expect(f.sends.filter((s) => s.disableMentions === 0)).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('связь реплик не становится целью respond_to ни по line, ни через отдельно возвращённый ответ', async () => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    for (const [id, text] of [
      ['question', 'Встреча где?'],
      ['response', 'Встреча в парке.'],
    ] as const)
      await f.storage.messages.append(f.scope, {
        chatId: chat,
        userId: 'vk:42',
        authorName: 'Саша',
        role: 'user',
        isGroupChat: true,
        messageId: id,
        timestamp: f.start - 1,
        text,
        ...(id === 'response' && { replyToMessageId: 'question' }),
      });
    f.complete.mockImplementationOnce(async (req) => {
      const { history } = JSON.parse(req.messages[0]!.text!);
      const ref = history.at(-1).replyTo;
      expect(ref).toMatch(/^line\d+$/);
      return calls(call('respond_to', { kind: 'message', ref, text: 'Не отправлять' }));
    });
    const id = f.submit(mention + ' Ответь Саше на вопрос о встрече');
    await f.published(id);
    expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(id);
    expect(f.sends.map((s) => s.text)).not.toContain('Не отправлять');
    f.complete.mockResolvedValueOnce(
      calls(
        call('run_code', {
          code: 'return (await callTool("history_search",{query:"Встреча"})).messages.find(r=>r.replyTo);',
          finish: true,
        }),
      ),
    );
    const next = f.submit(mention + ' Что писал Саша?');
    await f.published(next);
    const evidence = JSON.parse(f.complete.mock.lastCall![0].messages[0]!.text!).evidence;
    expect(evidence[0]).toMatchObject({ text: 'Встреча в парке.', ref: expect.any(String) });
    expect(evidence[0]).not.toHaveProperty('replyTo');
  } finally {
    await f.close();
  }
});

test('проверенное упоминание и ссылка уходят одним сообщением с уведомлением адресата', async () => {
  const f = await fixture({ greetings: { members: [41, 42] } });
  try {
    await f.journaled(f.submit('Где встреча?', 42));
    const body = 'Парк у фонтана. https://example.org/park';
    f.complete.mockResolvedValueOnce(
      calls(call('respond_to', { kind: 'participant', ref: 'mention1', text: body })),
    );
    const id = f.submit(mention + ' Передай [id42|Максим] адрес. ' + body);
    expect((await f.trace(id, 5500)).payload.publication).toMatchObject({
      status: 'delivered',
      addressing: 'mention',
    });
    expect(f.sends).toHaveLength(1);
    expect(f.sends[0]?.disableMentions).toBe(0);
    expect(f.sends[0]?.text).toMatch(/^\[id42\|[^\]]+\], /u);
    expect(f.sends[0]?.text.endsWith(body)).toBe(true);
  } finally {
    await f.close();
  }
});
