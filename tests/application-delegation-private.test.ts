import { expect, test, vi } from 'vitest';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { privateContextStore } from '../src/storage/private-context-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import type { DocumentOutput } from '../src/contracts/message-document';
import { answer, until } from './helpers/application-response-fixture';
import { call, calls, feedback, result, task, trial } from './helpers/delegation-fixture';

async function personal() {
  const app = await trial({ maintainLease: true });
  app.at(1000);
  const sent = () => app.sends.filter((s) => s.peer_id === 41);
  const scope = () => lifecycleBackend(app.storage).current('vk:41');
  async function ask(text: string, parent?: number) {
    const count = sent().length;
    const id = app.submit(text, 41, parent === undefined ? undefined : app.message(parent, 41), 41);
    await until(() => expect(sent().length).toBe(count + 1));
    tokenBudgetStore(app.storage).update(scope(), false, { total: 1_500_000 }, Date.now());
    return id;
  }
  return { ...app, scope, ask, sent };
}
test('поиск помощника ограничен выбранным разговором, ответ на старое сообщение выбирает его разговор', async () => {
  const f = await personal();
  try {
    const first = await f.ask('Значок. МаркерКнига.');
    await f.ask('/новый-контекст Отпуск');
    await f.ask('Значок. МаркерОзеро.');
    const lookup = async (text: string, ref?: number) => {
      f.main.mockResolvedValueOnce(calls(task('search', ['history_search'], [])));
      f.helper
        .mockResolvedValueOnce(calls(call('history_search', 'found', { query: 'Значок' })))
        .mockResolvedValueOnce(result('Нашёл', ['read:found']));
      await f.ask(text, ref);
      expect(feedback(f.main.mock.calls.at(-1)![0]).at(-1)).toMatchObject({ status: 'complete' });
      return JSON.stringify(f.helper.mock.calls.at(-1)![0].messages);
    };
    const vacation = await lookup('Что у нас на картинке?');
    expect(vacation).toContain('МаркерОзеро');
    expect(vacation).not.toContain('МаркерКнига');
    const original = await lookup('Уточни изображение.', first);
    expect(original).toContain('МаркерКнига');
    expect(original).not.toContain('МаркерОзеро');
    expect(privateContextStore(f.storage).number(f.scope())).toBe(1);
  } finally {
    await f.close();
  }
}, 20000);

test('другой разговор даёт только явно запрошенную выдержку на один ответ, отзыв запрещает повторную передачу', async () => {
  const f = await personal();
  try {
    await f.ask('/новый-контекст Работа');
    const source = await f.ask('Поездка назначена на 15 августа, билет 504.');
    await f.ask('Отдельный пароль янтарный.');
    await f.ask('/новый-контекст Отпуск');
    const query = 'Что мы обсуждали в «Работе» про поездку?';
    const read = calls(
      call('read_private_context', 'read', { reference: '«Работе»', query: 'поездку' }),
    );
    f.main
      .mockResolvedValueOnce(read)
      .mockResolvedValueOnce(calls(task('trip', [], ['requested1'])));
    f.helper.mockResolvedValueOnce(result('Билет', ['requested1']));
    await f.ask(query);
    expect(f.helper).toHaveBeenCalledOnce();
    const first = JSON.stringify(f.helper.mock.calls[0]![0].messages);
    expect(first).toContain('билет 504');
    expect(f.helper.mock.calls[0]![0].tools?.map((tool) => tool.name) ?? []).not.toContain(
      'read_private_context',
    );
    const initial = f.main.mock.calls.at(-3)![0];
    expect(JSON.stringify(initial)).not.toContain('requested1');
    expect(JSON.stringify(initial)).not.toContain('билет 504');
    expect(JSON.stringify(f.main.mock.calls.at(-2)![0].tools)).toContain('requested1');
    expect(first).not.toContain('янтарный');
    expect(privateContextStore(f.storage).number(f.scope())).toBe(3);
    f.main.mockResolvedValueOnce(calls(task('again', [], ['requested1'])));
    await f.ask('Ещё раз');
    expect(f.helper).toHaveBeenCalledOnce();
    expect(feedback(f.main.mock.calls.at(-1)![0]).at(-1)).toMatchObject({ status: 'unavailable' });
    const scope = f.scope();
    f.main
      .mockResolvedValueOnce(read)
      .mockResolvedValueOnce(calls(task('revoke', [], ['requested1'])));
    f.helper.mockImplementationOnce(async () => {
      f.db
        .prepare(
          `INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome)
        SELECT id,chat_id,?,'deleted' FROM messages WHERE chat_id=? AND platform_message_id=?`,
        )
        .run(scope.generation, scope.chatId, String(source));
      return result('СкрытыйБилет', ['requested1']);
    });
    const start = f.main.mock.calls.length;
    f.submit(query, 41, undefined, 41);
    await until(() => expect(f.helper).toHaveBeenCalledTimes(2));
    await until(() =>
      expect(
        f.db
          .prepare("SELECT count(*) FROM queue_jobs WHERE chat_id='vk:41' AND state<>'terminal'")
          .pluck()
          .get(),
      ).toBe(0),
    );
    expect(JSON.stringify(f.main.mock.calls.slice(start + 1))).not.toContain('СкрытыйБилет');
    expect(JSON.stringify(f.sent())).not.toContain('СкрытыйБилет');
  } finally {
    await f.close();
  }
}, 20000);

test('одна длинная реплика с файлом в личке, перезапуск при неизвестной квитанции не повторяет ветвь', async () => {
  const upload = vi.fn<(destination: number, file: DocumentOutput) => Promise<string>>(
    async () => 'doc-314_63',
  );
  const f = await trial({
    stopTimeoutMs: 100,
    documentFetch: vi.fn(),
    documentConverter: async () => ({ kind: 'unavailable' }),
    uploadDocument: upload,
  });
  const held = f.holdReceipt((text) => text.startsWith('Встреча в 19:45.'));
  try {
    f.submit('Привет', 41, undefined, 41);
    await until(() => expect(f.sends.some((row) => row.peer_id === 41)).toBe(true));
    f.sends.length = 0;
    const body = 'Встреча в 19:45.\n' + 'Сведения о поездке. '.repeat(95) + '\nПоправка сохранена.';
    f.main
      .mockResolvedValueOnce(calls(task('route')))
      .mockImplementationOnce(async (req) => ({ ...answer, text: feedback(req)[0].answer }));
    f.helper.mockResolvedValueOnce(
      result(body, ['current'], { evidence: [{ ref: 'current', quote: '19:45' }] }),
    );
    const id = f.submit('Приложи подробности о поездке в 19:45.', 41, undefined, 41);
    await held.entered;
    const before = f.main.mock.calls.length;
    await f.restart(true, [41], { retainReceipt: true });
    held.release();
    const trace = await f.trace(id, 9000, 41);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(f.sends.filter((row) => row.peer_id === 41)).toHaveLength(1);
    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0]![0]).toBe(41);
    expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString()).toBe(body);
    expect(f.main).toHaveBeenCalledTimes(before);
    expect(f.helper).toHaveBeenCalledOnce();
  } finally {
    held.release();
    await f.close();
  }
}, 20000);
