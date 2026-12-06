import { expect, test } from 'vitest';
import { noticeTemplate } from '../src/storage/notice-types';
import { answer, chat, fixture, mention } from './helpers/application-response-fixture';
import type { LlmRequest } from '../src/llm/types';

const call = (name: string, id: string, args: unknown) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});
const calls = (...tools: ReturnType<typeof call>[]) => ({
  kind: 'tool_calls' as const,
  text: null,
  usage: { input: 31, output: 7 },
  calls: tools,
});
const output = (request: LlmRequest, id: string) =>
  JSON.parse(request.messages.find((m) => m.role === 'tool' && m.callId === id)?.text ?? 'null');

test('обычный вход: Артёма находят по словоформе, читают только его историю и ветку', async () => {
  const app = await fixture({ greetings: { members: [41, 42, 73, 74] } });
  try {
    for (const [messageId, userId, authorName, text, replyToMessageId] of [
      ['root', 'vk:73', 'Артём Лесной', 'Маяк у ворот.', undefined],
      ['other', 'vk:74', 'Маша Полевая', 'Маяк незнакомого автора.', undefined],
      ['reply', 'vk:73', 'Артём Лесной', 'Договорились в шесть.', 'root'],
    ] as const)
      await app.storage.messages.append(app.scope, {
        chatId: chat,
        role: 'user',
        isGroupChat: true,
        timestamp: app.start - 1000,
        userId,
        authorName,
        text,
        messageId,
        ...(replyToMessageId && { replyToMessageId }),
      });

    app.complete
      .mockImplementationOnce(async (request) => {
        expect(request.tools?.map(({ name }) => name)).toEqual(['find_tools', 'run_code']);
        expect(request.messages.at(-1)?.text).not.toContain('"authorLabel"');
        return calls(
          call('find_tools', 'catalog', {
            query: 'участник по имени, поиск истории, дочитать ветку',
          }),
        );
      })
      .mockImplementationOnce(async (request) => {
        expect(output(request, 'catalog').tools.map(({ name }: { name: string }) => name)).toEqual([
          'participant_search',
          'history_search',
          'history_read',
        ]);
        return calls(
          call('run_code', 'facts', {
            finish: true,
            code: `const person = (await callTool("participant_search", {query: "Артёма"})).participants[0];
            const history = await callTool("history_search", {
              author: person.ref, query: "Маяк", from: ${JSON.stringify(new Date(app.start - 2000).toISOString())}
            });
            const branch = await callTool("history_read", {ref: history.messages[0].ref, replies: 1});
            const denied = await callTool("history_search", {chatId: "vk:1", query: "Маяк"});
            return {history: history.messages.map(m => m.text), branch: branch.messages.map(m => m.text), denied};`,
          }),
        );
      })
      .mockImplementationOnce(async (request) => {
        expect(request.tools).toBeUndefined();
        expect(JSON.parse(request.messages[0]?.text ?? '{}').evidence[0]).toEqual({
          history: ['Маяк у ворот.'],
          branch: ['Маяк у ворот.', 'Договорились в шесть.'],
          denied: { error: 'tool_denied' },
        });
        return answer;
      });
    const id = app.submit(mention + ' почему ты игнорируешь Артёма?');
    const trace = await app.trace(id, 6500);
    expect(trace.payload.publication).toMatchObject({ rowId: 'complete', status: 'delivered' });
    expect(app.complete).toHaveBeenCalledTimes(3);
  } finally {
    await app.close();
  }
});

test('справка по профилю и финальный текст после переполнения выдачи', async () => {
  const app = await fixture();
  try {
    app.complete
      .mockResolvedValueOnce(calls(call('find_tools', 'catalog', { query: 'справка команд' })))
      .mockResolvedValueOnce(
        calls(
          ...Array.from({ length: 6 }, (_, index) =>
            call('run_code', 'large-' + index, {
              code: 'const guide = await callTool("command_help", {topic:"профиль"}); return {guide, filler:"Ж".repeat(3000)};',
            }),
          ),
        ),
      )
      .mockImplementationOnce(async (request) => {
        expect(request.tools).toBeUndefined();
        expect(request.messages).toHaveLength(1);
        expect(request.messages[0]?.text).toContain('получить в личке');
        return { ...answer, text: 'Введи /профиль, список придёт в личку.' };
      });
    const id = app.submit(mention + ' Хочу посмотреть, что ты обо мне записал.');
    const trace = await app.trace(id, 4500);
    expect(
      trace.payload,
      JSON.stringify({
        tools: trace.payload.tools,
        responses: app.complete.mock.calls.map(([r]) =>
          r.messages.filter((m) => m.role === 'tool').map((m) => m.text.slice(0, 280)),
        ),
      }),
    ).toMatchObject({
      resultKind: 'complete',
      contextRecovery: true,
      publication: { rowId: 'complete', status: 'delivered' },
    });
    expect(app.sends.at(-1)?.text).toBe('Введи /профиль, список придёт в личку.');
    expect(app.sends.some((send) => send.text === noticeTemplate('context_limit'))).toBe(false);
  } finally {
    await app.close();
  }
});

test.each([false, true])(
  'после отзыва факта уведомление проверяет доступность вопроса (удалён=%s)',
  async (deleted) => {
    const app = await fixture();
    try {
      const source = await app.storage.messages.append(app.scope, {
        chatId: chat,
        userId: 'vk:73',
        role: 'user',
        authorName: 'Артём',
        isGroupChat: true,
        messageId: 'private-fact',
        timestamp: app.start - 1000,
        text: 'У ворот маяк.',
      });
      let id = 0;
      app.complete
        .mockResolvedValueOnce(calls(call('find_tools', 'catalog', { query: 'поиск истории' })))
        .mockResolvedValueOnce(
          calls(
            call('run_code', 'fact', {
              code: 'return (await callTool("history_search", {query:"маяк"})).messages[0].text;',
            }),
          ),
        )
        .mockImplementationOnce(async (request) => {
          expect(output(request, 'fact')).toBe('У ворот маяк.');
          return calls(
            ...Array.from({ length: 6 }, (_, index) =>
              call('run_code', 'large-' + index, {
                code: 'return "Ж".repeat(3000);',
              }),
            ),
          );
        })
        .mockImplementationOnce(async (request) => {
          expect(request.tools).toBeUndefined();
          app.db.prepare('DELETE FROM messages WHERE id=?').run(source.id);
          if (deleted) app.hideVkMessage(id);
          return { ...answer, text: 'У ворот маяк.' };
        });
      id = app.submit(mention + ' Найди сообщение в истории.');
      const { payload } = await app.trace(id, 5500);
      expect(
        payload,
        JSON.stringify({
          result: payload.resultKind,
          pub: payload.publication,
          tools: payload.tools,
          input: app.complete.mock.calls.map(([r]) => r.tools?.map((t) => t.name) ?? []),
        }),
      ).toMatchObject({
        contextRecovery: true,
        resultKind: 'context_limit',
        publication: { status: deleted ? 'suppressed' : 'delivered' },
      });
      expect(app.sends.filter((send) => send.text === 'У ворот маяк.')).toHaveLength(0);
      expect(
        app.sends.filter((send) => send.text === noticeTemplate('context_limit')),
      ).toHaveLength(deleted ? 0 : 1);
    } finally {
      await app.close();
    }
  },
  15_000,
);
