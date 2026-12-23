import { expect, test, vi } from 'vitest';
import { answer, fixture, mention } from './helpers/application-response-fixture';

function call(name: string, args: object) {
  return {
    kind: 'tool_calls' as const,
    text: null,
    usage: answer.usage,
    calls: [{ id: 'id_' + name, name, arguments: JSON.stringify(args) }],
  };
}
type App = Awaited<ReturnType<typeof fixture>>;
function ask(app: App, code: boolean, args: object) {
  if (code) app.complete.mockResolvedValueOnce(call('find_tools', { query: 'chat_activity' }));
  app.complete
    .mockResolvedValueOnce(
      code
        ? call('run_code', {
            code: 'return await callTool("chat_activity",' + JSON.stringify(args) + ');',
            finish: true,
          })
        : call('chat_activity', args),
    )
    .mockResolvedValueOnce({ ...answer, text: 'Видел один запрос.' });
}
function collected(app: App) {
  return app.db.prepare('SELECT actor,operation,outcome FROM tool_activity ORDER BY id').all();
}
test.each(['standard', 'code'] as const)(
  'обычный участник через %s видит автора исходной просьбы, текущее чтение в список не попадает',
  async (toolMode) => {
    const app = await fixture({
      toolMode,
      modelContextTokens: toolMode === 'standard' ? 16000 : 64000,
      groupReplyClient: { complete: async () => ({ ...answer, text: 'ответить' }) },
    });
    try {
      app.db.prepare('UPDATE tool_activity_start SET started_at=?').run(app.start - 86400000);
      const code = toolMode === 'code';
      app.complete
        .mockResolvedValueOnce(
          code
            ? call('run_code', {
                code: 'return await callTool("participant_mutes",{});',
                finish: true,
              })
            : call('participant_mutes', {}),
        )
        .mockResolvedValueOnce({ ...answer, text: 'Сейчас никто не в муте.' });
      const id = app.submit(mention + ' Кто сейчас в муте?', 43);
      await app.trace(id, 12000);
      expect(collected(app)).toContainEqual({
        operation: 'participant_mutes',
        actor: code ? 'code' : 'main',
        outcome: 'success',
      });
      app.at(8000);
      ask(app, code, { view: 'events', period: 'today', thread: true });
      const request = app.submit(
        mention + ' Кто и когда это проверял?',
        44,
        app.message(app.sends.at(-1)!.conversation_message_id),
      );
      const t = await app.trace(request, 12000);
      expect(collected(app)).toContainEqual({
        operation: 'chat_activity',
        actor: code ? 'code' : 'main',
        outcome: 'success',
      });
      const message = app.complete.mock.calls.at(-1)![0].messages.at(-1)!;
      if (!message.text) throw new Error('В следующем запросе нет сведений журнала.');
      const result = code ? JSON.stringify(JSON.parse(message.text).evidence) : message.text;
      expect(result).toContain('participant_mutes');
      expect(result).toMatch(/number.{1,6}43/u);
      expect(result).not.toMatch(/Кто сейчас|chat_activity|vk:|номер беседы/);
      expect(t.payload.publication.status).toBe('delivered');
      expect(app.sends.at(-1)?.text).toContain('один запрос');
    } finally {
      await app.close();
    }
  },
  30000,
);
test.each(['code', 'standard'] as const)(
  'в личке %s через тот же инструмент доступны лимиты, нет событий группы',
  async (toolMode) => {
    const app = await fixture({
      toolMode,
      modelContextTokens: toolMode === 'standard' ? 16000 : 64000,
      groupReplyClient: { complete: async () => ({ ...answer, text: 'ответить' }) },
    });
    try {
      app.db.prepare('UPDATE tool_activity_start SET started_at=?').run(app.start - 86400000);
      const code = toolMode === 'code';
      ask(app, code, { view: 'limits', ref: 'current' });
      const id = app.submit(mention + ' Сколько рисунков мне доступно?', 43);
      await app.trace(id, 12000);
      expect(app.complete.mock.calls.at(-1)?.[0].messages.at(-1)?.text).toContain(
        'dailyRequestLimit',
      );
      app.at(8000);
      ask(app, code, { view: 'events' });
      const dm = app.submit('А кто смотрел лимиты сегодня?', 43, undefined, 43);
      await vi.waitFor(() => expect(app.sends.some((m) => m.peer_id === 43)).toBe(true), {
        timeout: 12000,
      });
      await app.trace(dm, 12000, 43);
      expect(
        collected(app).filter(
          (row) => (row as { operation: string }).operation === 'chat_activity',
        ),
      ).toHaveLength(2);
      expect(app.complete.mock.calls.at(-1)?.[0].messages.at(-1)?.text).toMatch(/events.{1,4}\[\]/);
    } finally {
      await app.close();
    }
  },
  30000,
);
