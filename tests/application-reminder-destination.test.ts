import { expect, test } from 'vitest';
import { remindersFixture, peer, until } from './helpers/application-reminders-fixture';
const minute = 60000;
function answerTopic(f: Awaited<ReturnType<typeof remindersFixture>>, continueHere: boolean) {
  for (const [name, args] of [
    ['find_tools', { query: 'create_reminder' }],
    ['create_reminder', { continueHere }],
  ] as const)
    f.complete.mockResolvedValueOnce({
      kind: 'tool_calls',
      calls: [{ name, id: name, arguments: JSON.stringify(args) }],
      text: null,
      usage: { input: 1, output: 1 },
    });
}
const input = '[club314|Пенёк] /Напомни мне через 20 минут забрать билет';
test.each([
  'доставка',
  'потеря квитанции',
  'удаление просьбы после согласия',
  'отмена',
  'отказ',
  'другой участник',
  'истёк срок',
  'исправление',
  'новая просьба',
  'уточнение',
])(
  'закрытая личка, %s',
  async (mode) => {
    const f = await remindersFixture();
    try {
      f.privateAccess(41, false);
      f.massAllowed(false);
      const request = f.send(
        mode === 'уточнение' ? '[club314|Пенёк] /Напомни мне забрать билет' : input,
        41,
        peer,
      );
      await until(() => expect(f.sends.at(-1)?.text).toContain('Сообщение увидит вся беседа'));
      const prompt = f.sends.at(-1)!;
      const count = () =>
        f.db.prepare("SELECT count(*) FROM group_reminders WHERE state='pending'").pluck().get();
      expect(count()).toBe(0);
      expect(prompt.text).not.toContain('билет');
      if (mode === 'истёк срок') f.at(f.origin + 16 * minute);
      if (mode === 'исправление') Object.assign(request, { text: input + ' и паспорт' });
      if (mode === 'новая просьба') {
        f.send(input + ' номер два', 41, peer);
        await until(() => expect(f.sends).toHaveLength(2));
      }
      const consent = f.send(
        mode === 'отказ' ? 'нет' : 'да',
        mode === 'другой участник' ? 42 : 41,
        peer,
        undefined,
        prompt,
      );
      if (mode === 'уточнение') {
        await until(() => expect(f.sends.at(-1)?.text).toContain('Когда напомнить'));
        f.send('через 20 минут', 41, peer, undefined, f.sends.at(-1));
      }
      if (
        ![
          'доставка',
          'потеря квитанции',
          'удаление просьбы после согласия',
          'отмена',
          'уточнение',
        ].includes(mode)
      ) {
        await f.halt();
        expect(count()).toBe(0);
        return;
      }
      await until(() => expect(count()).toBe(1));
      const row = f.db.prepare('SELECT id,due_at,personal_reply FROM group_reminders').get() as {
        id: number;
        due_at: number;
        personal_reply: string;
      };
      expect(row.due_at).toBe(f.origin + 20 * minute);
      expect(row.personal_reply).toBe(String(request.conversation_message_id));
      await until(() => expect(f.sends.at(-1)?.text).toContain('Напомню вам здесь'));
      f.repeat(consent);
      if (mode === 'отмена') {
        f.send('/отмени напоминание здесь #' + row.id, 41, peer);
        await until(() => expect(count()).toBe(0));
        expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('cancelled');
        return;
      }
      await f.halt();
      if (mode === 'потеря квитанции') {
        f.lost('Напоминаю вам');
        f.hide('Напоминаю вам');
      }
      if (mode === 'удаление просьбы после согласия')
        f.hideMessage(request.conversation_message_id);
      f.at(f.origin + 20 * minute);
      await f.launch();
      await f.resolve(('vk:' + peer) as `vk:${number}`);
      if (mode === 'удаление просьбы после согласия') {
        await until(() =>
          expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('cancelled'),
        );
        expect(f.sends.some((s) => s.text.includes('билет'))).toBe(false);
        return;
      }
      await until(() => expect(f.sends.filter((s) => s.text.includes('билет'))).toHaveLength(1));
      const delivered = f.sends.at(-1)!;
      expect(delivered.text).not.toMatch(/@all|@online|@все/iu);
      expect(delivered.reply_message?.conversation_message_id).toBe(
        request.conversation_message_id,
      );
      expect(delivered.peer_id).toBe(peer);
      if (mode === 'потеря квитанции') {
        await until(() =>
          expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('unknown'),
        );
        await f.halt();
        await f.launch();
        await f.resolve(('vk:' + peer) as `vk:${number}`);
        expect(f.sends.filter((s) => s.text.includes('билет'))).toHaveLength(1);
        return;
      }
      await until(() =>
        expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe('delivered'),
      );
    } finally {
      await f.close();
    }
  },
  20000,
);

test.each([
  ['через 20 минут', 'О чём', 'Нет, не надо. Это только в личке', false],
  ['через 20 минут', 'О чём', 'Передумал, лучше в личку', false],
  ['через 20 минут', 'О чём', 'Не в группе, только в ЛС', false],
  ['забрать билет', 'Когда', '/Напомни мне через 20 минут о враче', false],
  ['забрать билет', 'Когда', 'Нет, через 20 минут в личку', false],
  ['через 20 минут', 'О чём', 'Не забыть документы', true],
] as const)(
  'согласие на группу ограничено прежней просьбой — %s → %s → %s',
  async (request, prompt, answer, allowed) => {
    const f = await remindersFixture();
    try {
      f.privateAccess(41, false);
      f.massAllowed(false);
      f.send('[club314|Пенёк] /Напомни мне ' + request, 41, peer);
      await until(() => expect(f.sends.at(-1)?.text).toContain('Сообщение увидит вся беседа'));
      f.send('да', 41, peer, undefined, f.sends.at(-1));
      await until(() => expect(f.sends.at(-1)?.text).toContain(prompt));
      if (prompt === 'О чём') answerTopic(f, allowed);
      f.send(answer, 41, peer, undefined, f.sends.at(-1));
      await until(() =>
        expect(f.sends.at(-1)?.text).toContain(allowed ? 'Напомню вам здесь' : 'Не буду назначать'),
      );
      const rows = f.db.prepare("SELECT text FROM group_reminders WHERE state='pending'").all();
      expect(rows).toEqual(allowed ? [{ text: answer }] : []);
      expect(f.sends.some((message) => message.text.includes(answer))).toBe(false);
    } finally {
      await f.close();
    }
  },
  20000,
);

test.each([
  'без изменений',
  'удалено согласие',
  'изменено согласие',
  'удалена тема',
  'изменена тема',
  'отозвано до уточнения',
])(
  'после перезапуска сверяется каждый ответ автора — %s',
  async (mode) => {
    const f = await remindersFixture();
    try {
      f.privateAccess(41, false);
      f.massAllowed(false);
      f.send('[club314|Пенёк] /Напомни мне через 20 минут', 41, peer);
      await until(() => expect(f.sends.at(-1)?.text).toContain('Сообщение увидит вся беседа'));
      const consent = f.send('да', 41, peer, undefined, f.sends.at(-1));
      await until(() => expect(f.sends.at(-1)?.text).toContain('О чём напомнить'));
      const question = f.sends.at(-1)!;
      await f.halt();
      await f.launch();
      await f.resolve(('vk:' + peer) as `vk:${number}`);
      if (mode === 'отозвано до уточнения') f.hideMessage(consent.conversation_message_id);
      answerTopic(f, true);
      const subject = f.send('Забрать результаты', 41, peer, undefined, question);
      if (mode === 'отозвано до уточнения') {
        await until(() => expect(f.sends.at(-1)?.text).toContain('Не удалось подтвердить'));
        expect(f.db.prepare('SELECT count(*) FROM group_reminders').pluck().get()).toBe(0);
        return;
      }
      await until(() => expect(f.sends.at(-1)?.text).toContain('Напомню вам здесь'));
      const replies = String(
        f.db
          .prepare("SELECT reply_sources FROM group_reminders WHERE state='pending'")
          .pluck()
          .get(),
      );
      expect(JSON.parse(replies)).toEqual(
        [consent, subject].map((row) => ({
          messageId: String(row.conversation_message_id),
          digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
        })),
      );
      await f.halt();
      if (mode === 'удалено согласие') f.hideMessage(consent.conversation_message_id);
      if (mode === 'изменено согласие') Object.assign(consent, { text: 'нет' });
      if (mode === 'удалена тема') f.hideMessage(subject.conversation_message_id);
      if (mode === 'изменена тема') Object.assign(subject, { text: 'другой текст' });
      f.at(f.origin + 20 * minute);
      await f.launch();
      await f.resolve(('vk:' + peer) as `vk:${number}`);
      const ok = mode === 'без изменений';
      await until(() =>
        expect(f.db.prepare('SELECT state FROM group_reminders').pluck().get()).toBe(
          ok ? 'delivered' : 'cancelled',
        ),
      );
      expect(f.sends.filter((message) => message.text.includes('Забрать результаты'))).toHaveLength(
        ok ? 1 : 0,
      );
      expect(f.db.prepare('SELECT reply_sources FROM group_reminders').pluck().get()).toBeNull();
    } finally {
      await f.close();
    }
  },
  20000,
);
