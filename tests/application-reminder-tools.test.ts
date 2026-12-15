import { expect, test } from 'vitest';
import { remindersFixture, until, peer } from './helpers/application-reminders-fixture';
import { reminderNumber, reminderTaskText } from '../src/core/reminders/model-intent';

const call = (name: string, args: Record<string, unknown>) => ({
  kind: 'tool_calls' as const,
  calls: [{ id: name, name, arguments: JSON.stringify(args) }],
  text: null,
  usage: { input: 1, output: 1 },
});

test('личная свободная просьба из беседы открывает действие после поиска и подтверждается только автору', async () => {
  const f = await remindersFixture();
  try {
    f.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'create_reminder' }))
      .mockImplementationOnce(async (req) => {
        expect(req.tools?.map((t) => t.name)).toContain('create_reminder');
        return call('create_reminder', { text: 'проверить заявку' });
      });
    f.at(f.origin + 4 * 60000);
    f.send(
      '[club314|Пенёк] Через 20 минут мне нужно проверить заявку. Поставь напоминание',
      41,
      peer,
      f.origin,
    );
    await until(() =>
      expect(f.pending()[0]).toMatchObject({
        text: 'проверить заявку',
        dueAt: f.origin + 20 * 60000,
      }),
    );
    await until(() =>
      expect(
        f.sends.filter((row) => row.text.includes('проверить заявку')).map((row) => row.peer_id),
      ).toEqual([41]),
    );
  } finally {
    await f.close();
  }
});

test('сервис проверяет аргументы автора без выбора намерения по глаголу', () => {
  expect(reminderTaskText('Завтра дай знать про встречу', 'про встречу')).toBe('про встречу');
  expect(reminderTaskText('Сказали «про встречу»', 'про встречу')).toBeUndefined();
  expect(reminderNumber('Сними №32, оставь другое', 32)).toBe(true);
  expect(reminderNumber('Сними «№32»', 32)).toBe(false);
  expect(reminderNumber('В 12:00', 12)).toBe(false);
});

test('личное чтение доступно только в личке и ответ со списком проходит вне журнала', async () => {
  const f = await remindersFixture();
  try {
    f.send('/Напомни мне через 20 минут забрать ключи');
    await until(() => expect(f.sends.some((s) => s.text.includes('забрать ключи'))).toBe(true));
    f.send('[club314|Пенёк] /Напомни мне через 30 минут забрать папку', 41, peer);
    await until(() =>
      expect(f.sends.some((s) => s.peer_id === 41 && s.text.includes('забрать папку'))).toBe(true),
    );
    const read = () =>
      f.complete
        .mockResolvedValueOnce(call('find_tools', { query: 'list_my_reminders' }))
        .mockResolvedValueOnce(
          call('run_code', {
            code: 'const first = await callTool("list_my_reminders", {}); const next = first.next ? await callTool("list_my_reminders", {cursor:first.next}) : null; return [first.reminders, next?.reminders];',
          }),
        );
    read().mockImplementationOnce(async (req) => {
      expect(req.messages.some((m) => m.role === 'tool' && m.text?.includes('забрать ключи'))).toBe(
        true,
      );
      expect(req.messages.some((m) => m.role === 'tool' && m.text?.includes('забрать папку'))).toBe(
        true,
      );
      return {
        kind: 'complete',
        text: 'Ваше дело сегодня — забрать ключи.',
        usage: { input: 1, output: 1 },
      };
    });
    f.send('Что у меня запланировано?');
    await until(() =>
      expect(
        f.sends.some((s) => s.peer_id === 41 && s.text === 'Ваше дело сегодня — забрать ключи.'),
      ).toBe(true),
    );
    expect(
      f.db
        .prepare('SELECT count(*) FROM messages WHERE text=?')
        .pluck()
        .get('Ваше дело сегодня — забрать ключи.'),
    ).toBe(0);
    expect(f.sends.filter((s) => s.text.includes('сроки ваших назначений'))).toHaveLength(1);
    const keys = f.pending().find((row) => row.text === 'забрать ключи')!;
    f.send('/Отмени напоминание ' + keys.id);
    await until(() =>
      expect(f.pending().find((row) => row.id === keys.id)?.state).toBe('cancelled'),
    );
    read().mockImplementationOnce(async (req) => {
      const pages = req.messages
        .filter((m) => m.role === 'tool')
        .map((m) => m.text)
        .join(' ');
      expect(pages).toContain('забрать папку');
      expect(pages).not.toContain('забрать ключи');
      return { kind: 'complete', text: 'Осталось забрать папку.', usage: { input: 1, output: 1 } };
    });
    f.send('Что у меня запланировано?');
    await until(() =>
      expect(f.sends.some((s) => s.peer_id === 41 && s.text === 'Осталось забрать папку.')).toBe(
        true,
      ),
    );
    expect(f.sends.filter((s) => s.text.includes('сроки ваших назначений'))).toHaveLength(1);
    f.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'list_my_reminders' }))
      .mockImplementationOnce(async (req) => {
        const result = req.messages
          .filter((m) => m.role === 'tool')
          .map((m) => m.text)
          .join(' ');
        expect(result).not.toContain('list_my_reminders');
        expect(result).not.toContain('забрать папку');
        return {
          kind: 'complete',
          text: 'Личный список доступен в личке.',
          usage: { input: 1, output: 1 },
        };
      });
    f.send('[club314|Пенёк] Какие у меня напоминания?', 41, peer);
    await until(() =>
      expect(
        f.sends.some((s) => s.peer_id === peer && s.text === 'Личный список доступен в личке.'),
      ).toBe(true),
    );
  } finally {
    await f.close();
  }
});

test('скрипт и отдельный вызов с подменой получателя не создают задания', async () => {
  const f = await remindersFixture();
  try {
    f.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'create_reminder' }))
      .mockResolvedValueOnce(
        call('run_code', { code: 'return await callTool("create_reminder",{text:"взять ключи"})' }),
      )
      .mockResolvedValueOnce(call('create_reminder', { text: 'взять ключи', userId: 'vk:42' }))
      .mockResolvedValueOnce({
        kind: 'complete',
        text: 'Я всё поставил.',
        usage: { input: 1, output: 1 },
      });
    f.send('[club314|Пенёк] Через 20 минут нужно взять ключи. Поставь напоминание', 41, peer);
    await until(() =>
      expect(f.sends.some((s) => s.text.includes('Проверьте назначение'))).toBe(true),
    );
    expect(f.pending()).toHaveLength(0);
    expect(f.sends.some((s) => s.text.includes('Я всё поставил'))).toBe(false);
  } finally {
    await f.close();
  }
});

test('первая попытка после срока уточняет время в личке и сохраняет исходное поручение', async () => {
  const f = await remindersFixture();
  try {
    f.at(f.origin + 21 * 60000);
    f.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'create_reminder' }))
      .mockResolvedValueOnce(call('create_reminder', { text: 'проверить заявку' }));
    f.send(
      '[club314|Пенёк] Через 20 минут мне нужно проверить заявку. Поставь напоминание',
      41,
      peer,
      f.origin,
    );
    await until(() =>
      expect(f.pending()).toEqual([
        expect.objectContaining({ state: 'draft', dueAt: null, text: 'проверить заявку' }),
      ]),
    );
    await until(() =>
      expect(
        f.sends.some((s) => s.peer_id === 41 && s.text.includes('точное время в будущем')),
      ).toBe(true),
    );
    expect(f.sends.filter((s) => s.peer_id === peer)).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test.each(['потеря', 'уточнение'])(
  'диагностика назначения отдельно от квитанции, %s',
  async (kind) => {
    const f = await remindersFixture();
    try {
      if (kind === 'потеря') f.lost('Напомню вам');
      else f.at(f.origin + 21 * 60000);
      f.complete
        .mockResolvedValueOnce(call('find_tools', { query: 'create_reminder' }))
        .mockResolvedValueOnce(call('create_reminder', { text: 'проверить заявку' }));
      f.send(
        '[club314|Пенёк] Через 20 минут мне нужно проверить заявку. Поставь напоминание',
        41,
        peer,
        f.origin,
      );
      await until(() => {
        const record = f.db
          .prepare(
            'SELECT payload FROM response_traces WHERE finished_at IS NOT NULL ORDER BY job_id DESC LIMIT 1',
          )
          .pluck()
          .get();
        expect(record).toBeDefined();
        const result = JSON.parse(String(record)).diagnostics.calls.find(
          (t: { name: string }) => t.name === 'create_reminder',
        );
        expect(result?.repeatBlocked).toBe(true);
        if (kind === 'потеря')
          expect(result).toMatchObject({ committed: true, confirmation: 'unknown' });
        else expect(result?.committed).toBeUndefined();
      });
      expect(f.pending()).toHaveLength(1);
      expect(
        f.attempt.mock.calls.filter(
          ([method, args]) =>
            method === 'messages.send' && String(args.message).startsWith('Напомню вам'),
        ),
      ).toHaveLength(kind === 'потеря' ? 1 : 0);
    } finally {
      await f.close();
    }
  },
);

test('адресат и время личной просьбы без слова «напомни», отмена по номеру только у автора', async () => {
  const f = await remindersFixture();
  try {
    f.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'create_reminder' }))
      .mockResolvedValueOnce(call('create_reminder', { text: 'забрать заказ' }));
    f.send('Маякни мне через 20 минут, надо забрать заказ');
    await until(() =>
      expect(f.pending()[0]).toMatchObject({
        text: 'забрать заказ',
        dueAt: f.origin + 20 * 60_000,
        state: 'pending',
      }),
    );
    const id = f.pending()[0]!.id;
    for (const user of [42, 41]) {
      f.complete
        .mockResolvedValueOnce(call('find_tools', { query: 'cancel_reminder' }))
        .mockResolvedValueOnce(call('cancel_reminder', { id }));
      f.send('Сними, пожалуйста, №' + id, user);
      if (user === 42) {
        await until(() =>
          expect(
            f.sends.some((s) => s.peer_id === 42 && s.text === 'Напоминание не найдено.'),
          ).toBe(true),
        );
        expect(f.pending()[0]!.state).toBe('pending');
      } else await until(() => expect(f.pending()[0]!.state).toBe('cancelled'));
    }
    expect(f.sends.some((s) => s.peer_id === 42 && s.text.includes('забрать заказ'))).toBe(false);
  } finally {
    await f.close();
  }
});

test('обсуждение и выбор схемы без чтения не уведомляют о передаче списка и не перехватывают обычный ответ', async () => {
  const f = await remindersFixture();
  try {
    f.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'list_my_reminders' }))
      .mockResolvedValueOnce({
        kind: 'complete',
        text: 'Можно узнать свои планы в личке.',
        usage: { input: 1, output: 1 },
      });
    f.send('Не показывай мои напоминания. Где их можно посмотреть?');
    await until(() =>
      expect(f.sends.some((s) => s.text === 'Можно узнать свои планы в личке.')).toBe(true),
    );
    expect(f.sends.some((s) => s.text.includes('сроки ваших назначений'))).toBe(false);
    expect(f.pending()).toEqual([]);
    expect(
      f.db
        .prepare('SELECT COUNT(*) FROM messages WHERE text=?')
        .pluck()
        .get('Можно узнать свои планы в личке.'),
    ).toBe(1);
  } finally {
    await f.close();
  }
});
