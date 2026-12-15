import { toolCall } from './helpers/application-chat-actions';
import { expect, test } from 'vitest';
import { groupDialogues, projectFacts, projectHistory } from '../src/evals/group-dialogues';
import { runDialogue } from '../src/evals/runner';
import { answer, fixture, mention } from './helpers/application-response-fixture';

const base = groupDialogues.find((row) => row.id === 'dialogue-project-stale')!;
test.each(['s4', 's5', 'none'] as const)(
  'карточка %s не меняет порядок решений с одинаковым названием',
  async (topic) => {
    for (const pause of [true, false]) {
      const history = projectHistory(true, 'long').map((row, i, all) =>
        pause && (i === 3 || i === 4) ? { ...row, text: all[7 - i]!.text } : row,
      );
      const scene = { ...base, topic, history, historyLimit: 32, ...projectFacts(!pause) };
      const row = await runDialogue(scene, {
        client: {
          async complete(req) {
            if (!req.messages.some((m) => m.role === 'tool'))
              return toolCall('history_discussion', { subject: 'Облачный город' });
            const data = JSON.parse(req.messages[0]!.text!);
            expect(req.system).toContain('позднее возражение');
            const choice = data.topicEvidence?.statements ?? data.history;
            const last = choice
              .filter((r: { text: string }) => /Пока отложим|Мы всё согласовали/u.test(r.text))
              .at(-1);
            expect(last).toBeDefined();
            return {
              ...answer,
              text: projectFacts(last.text.includes('Мы всё согласовали')).reference,
            };
          },
        },
      });
      expect(row.outcome).toBe('passed');
      expect(row.dialogue).toMatchObject({ recorded: true, recipient: 'current' });
    }
  },
  20000,
);

test.each(['до чтения', 'до отправки', 'без отзыва'])(
  'решающее сообщение темы — %s',
  async (when) => {
    const f = await fixture({ modelContextTokens: 32000, threshold: 20, limit: 20 });
    try {
      f.complete.mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        usage: answer.usage,
        calls: [
          {
            name: 'respond_topic',
            id: 'open',
            arguments: JSON.stringify({
              title: 'Полёт',
              answer: 'Положил на паузу.',
              changes: [{ key: 'решение', value: 'На паузе', before: '' }],
            }),
          },
        ],
      });
      const question = f.submit(mention + ' Полёт пока на паузе.');
      await f.published(question);
      const source = f.submit('Согласовали только опытный модуль.', 42, f.message(question));
      await f.journaled(source);
      const row = (await f.storage.messages.list(f.scope, { limit: 10 })).find(
        (r) => r.messageId === String(source),
      )!;
      const hide = () =>
        f.db
          .prepare(
            "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(?,?,?,'deleted')",
          )
          .run(row.id, f.scope.chatId, f.scope.generation);
      if (when === 'до чтения') hide();
      await f.restart(true);
      const sentBefore = f.sends.length;
      let checked = false;
      f.complete.mockResolvedValueOnce(toolCall('history_discussion', { subject: 'Полёт' }));
      f.complete.mockImplementationOnce(async (req) => {
        const data = JSON.parse(req.messages[0]!.text!);
        const evidence = JSON.stringify(data.topicEvidence?.statements ?? data.history);
        expect(evidence).toContain('паузе');
        const visible = evidence.includes('опытный модуль');
        expect(visible).toBe(when !== 'до чтения');
        if (when === 'до отправки') hide();
        checked = true;
        return {
          ...answer,
          text: visible ? 'Только опытный модуль.' : 'Вижу паузу. Было продолжение?',
        };
      });
      const id = f.submit(mention + ' Что решили про Полёт?', 44);
      const result = await f.trace(id, 7000);
      expect(checked).toBe(true);
      if (when === 'до отправки') {
        expect(result.payload.publication.status).not.toBe('delivered');
        expect(f.sends).toHaveLength(sentBefore);
      } else {
        expect(result.payload.publication.status).toBe('delivered');
        expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(id);
        expect(f.sends.at(-1)?.text).toContain(
          when === 'до чтения' ? 'продолжение' : 'опытный модуль',
        );
      }
    } finally {
      await f.close();
    }
  },
  15000,
);
