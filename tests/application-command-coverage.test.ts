import { expect, test } from 'vitest';
import { parseChatControl } from '../src/core/chat-control/commands';
import { parseAdminRecoveryCommand } from '../src/core/admin-recovery/commands';
import { parseReminderCommand } from '../src/core/reminders/commands';
import { parseHistoryCommand } from '../src/core/history-retention/commands';
import {
  parseQuestionnaireView,
  parseQuestionnaireCommand,
} from '../src/app/questionnaire-commands';
import { explicitOrder } from '../src/app/command-help';
import { controlCases, reminderCases, commandExamples } from './helpers/command-cases';
import { fixture, until, peer } from './helpers/application-response-fixture';

test('проверка независимых входов команд и действий с аргументами', () => {
  for (const [text, kind] of controlCases)
    expect(parseChatControl(text, 'group')?.command, text).toMatchObject({ kind });
  for (const [text, kind] of reminderCases)
    expect(parseReminderCommand(text, false), text).toMatchObject({ kind });
  const target = 'vk:2000000041@7';
  expect(parseChatControl('/включить-бота ' + target, 'private')).toMatchObject({
    command: { kind: 'on' },
    target: { generation: 7 },
  });
  expect(parseChatControl('/почему ты так ответил ' + target, 'private')?.command).toBe('explain');
  expect(parseAdminRecoveryCommand('/беседы-без-админов')?.kind).toBe('list');
  expect(parseAdminRecoveryCommand('/восстановить-админа ' + target + ' vk:42')?.kind).toBe(
    'recover',
  );
  expect(parseAdminRecoveryCommand('/повторить-подтверждение 12')?.kind).toBe('retry');
  expect(parseHistoryCommand('/очистить-историю', 'group')?.kind).toBe('request');
  expect(parseHistoryCommand('/подтвердить-очистку ' + 'a'.repeat(32), 'group')?.kind).toBe(
    'confirm',
  );
  expect(parseHistoryCommand('/подтвердить-очистку да', 'group')?.kind).toBe('invalid');
  expect(['/анкета', '/анкета пауза', '/анкета отмена'].map(parseQuestionnaireCommand)).toEqual([
    'open',
    'pause',
    'cancel',
  ]);
  expect(parseQuestionnaireView('/анкета показать @id42')).toBe('@id42');
  for (const name of ['нарисуй', 'презентация', 'исследуй'])
    expect(explicitOrder('/' + name + ' 2 темы')).toEqual({ command: name, input: '2 темы' });
});
test('ответы команд участника приходят только в исходную группу, без обращения к модели', async () => {
  const app = await fixture();
  try {
    for (const [text, , , expected] of commandExamples) {
      const start = app.sends.length;
      app.submit(text, 41);
      await until(() =>
        expect(
          app.sends.slice(start).some((s) => s.peer_id === peer && s.text.includes(expected)),
          text,
        ).toBe(true),
      );
      expect(app.sends.slice(start).every((s) => s.peer_id === peer)).toBe(true);
    }
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
