import { test, expect, vi } from 'vitest';
import type { LlmRequest } from '../src/llm/types';
import { recordWarning } from '../src/storage/mute-status';
import {
  fixture,
  answer,
  mention,
  peer,
  group,
  until,
} from './helpers/application-response-fixture';
import {
  addRestriction,
  liftRestriction,
  reserveAttempt,
  restriction,
} from '../src/storage/chat-restrictions';
const tool = 'participant_mutes';
function call(mode: 'code' | 'standard', args: object = {}) {
  const code = 'return await callTool("participant_mutes",' + JSON.stringify(args) + ');';
  return {
    kind: 'tool_calls' as const,
    text: null,
    usage: answer.usage,
    calls: [
      {
        id: 'check',
        name: mode === 'code' ? 'run_code' : tool,
        arguments: JSON.stringify(mode === 'code' ? { code, finish: true } : args),
      },
    ],
  };
}
type App = Awaited<ReturnType<typeof fixture>>;
function seed(app: App) {
  const { db, scope, start } = app;
  const user = 'vk:52';
  const revision = addRestriction(db, scope, user, 'mute', start - 1000, null, null)!;
  const row = restriction(db, scope, user, 'mute', start)!;
  for (const key of ['a', 'a', 'b']) reserveAttempt(db, row, key);
  return revision;
}
test.each(['standard', 'code'] as const)(
  'участник спрашивает обо всех мутах через %s',
  async (toolMode) => {
    const app = await fixture({ toolMode, modelContextTokens: 64000 });
    try {
      const revision = seed(app);
      app.complete
        .mockResolvedValueOnce(call(toolMode))
        .mockResolvedValueOnce({ ...answer, text: 'За время мута я видел два сообщения.' });
      const trace = await app.trace(app.submit(mention + ' Кто сейчас в муте?', 43), 12000);
      const requests = app.complete.mock.calls.map(([r]) => r);
      expect(JSON.stringify(requests[0]?.tools)).toContain(tool);
      expect(JSON.stringify(requests.at(-1)?.messages)).toContain('messages');
      expect(JSON.stringify(requests.at(-1)?.messages)).toMatch(/messages.{1,6}:2/u);
      expect(JSON.stringify(requests)).not.toContain(revision);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(app.sends.at(-1)?.text).toContain('два сообщения');
    } finally {
      await app.close();
    }
  },
);
test('настоящее предупреждение и следующий вопрос без текста служебного сообщения', async () => {
  const choice = vi.fn(async (_input: LlmRequest) => ({
    ...answer,
    text: JSON.stringify({ mode: 'direct' }),
  }));
  const app = await fixture({
    groupReplyClient: { complete: async () => ({ ...answer, text: 'ответить' }) },
    taskChoiceClient: { complete: choice },
    modelContextTokens: 64000,
    toolMode: 'code',
  });
  try {
    const revision = seed(app);
    const text = 'Только служебный текст без доступа модели';
    recordWarning(
      app.storage,
      app.scope,
      { messageId: '5', userId: 'vk:-314', authorName: 'Пенёк', timestamp: app.start },
      text,
      revision,
    );
    const parent = app.message(app.submit(text, -group, undefined, peer, false, 5));
    app.complete.mockResolvedValueOnce({
      ...answer,
      text: 'Снять мут может администратор в кабинете.',
    });
    const first = app.submit('Ты можешь снять мут?', 43, parent, peer, false, 1001);
    await app.trace(first, 12000);
    expect(choice.mock.calls[0]?.[0].system).toContain('предупреждение о муте');
    expect(app.complete.mock.calls[0]?.[0].system).toContain('предупреждение о муте');
    expect(app.complete.mock.calls[0]?.[0].system).toContain('Ты — Пенёк');
    const reply = app.sends.at(-1)!;
    app.complete
      .mockResolvedValueOnce(call('code', { ref: 'warning' }))
      .mockResolvedValueOnce({ ...answer, text: 'Видел две попытки.' });
    app.at(8000);
    const second = app.submit(
      'А сколько раз пытался?',
      43,
      app.message(reply.conversation_message_id),
    );
    await app.trace(second, 12000);
    expect(choice.mock.calls.at(-1)?.[0].system).toContain('предупреждение о муте');
    expect(JSON.stringify(app.complete.mock.calls.at(-1)?.[0].messages)).toMatch(
      /messages.{1,6}:2/u,
    );
    expect(JSON.stringify([app.complete.mock.calls, choice.mock.calls])).not.toContain(text);
    expect(app.sends.at(-1)?.text).toBe('Видел две попытки.');
    app.at(16000);
    app.complete.mockClear();
    const forwarded = app.submit(mention + ' Как сделать снимок чётче?', 43, undefined, peer, [
      parent,
    ]);
    await app.trace(forwarded, 12000);
    expect(app.complete).toHaveBeenCalled();
    expect(app.complete.mock.calls.at(-1)?.[0].system).not.toContain('предупреждение о муте');
    expect(
      app.db.prepare("SELECT count(*) FROM chat_restrictions WHERE kind='mute'").pluck().get(),
    ).toBe(1);
  } finally {
    await app.close();
  }
});
test('в личке нет инструмента группы, в обычном диалоге нет ложного предупреждения', async () => {
  const app = await fixture({ modelContextTokens: 64000, toolMode: 'code' });
  try {
    seed(app);
    const source = app.submit('Участник пытался написать во время мута.', 42);
    await app.journaled(source);
    const check = app.submit(mention + ' Как снять мутное фото?', 43, app.message(source));
    await app.trace(check, 12000);
    expect(app.complete.mock.calls.at(-1)?.[0].system).not.toContain('предупреждение о муте');
    app.at(10000);
    app.complete.mockClear();
    const personal = app.submit('Кто сейчас в муте?', 43, undefined, 43);
    await vi.waitFor(() => expect(app.sends.some((row) => row.peer_id === 43)).toBe(true), {
      timeout: 10000,
    });
    await app.trace(personal, 12000, 43);
    expect(app.complete).toHaveBeenCalled();
    expect(JSON.stringify(app.complete.mock.calls)).not.toContain(tool);
  } finally {
    await app.close();
  }
});

test('снятие после чтения и до передачи отменяет устаревшую публикацию', async () => {
  const app = await fixture({ modelContextTokens: 64000, toolMode: 'code', hold: true });
  try {
    const revision = seed(app);
    app.complete
      .mockResolvedValueOnce(call('code'))
      .mockResolvedValueOnce({ ...answer, text: 'У участника два сообщения.' });
    app.submit(mention + ' Кто в муте?', 43);
    await until(() => expect(app.holds).toHaveLength(1));
    expect(liftRestriction(app.db, app.scope, revision, 'vk:52')).toBe(true);
    app.holds[0]!.release();
    await app.holds[0]!.finished;
    expect(app.sends).toHaveLength(0);
  } finally {
    await app.close();
  }
}, 15000);
