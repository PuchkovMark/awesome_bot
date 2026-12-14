import { expect, test } from 'vitest';
import { recoveryNote } from '../src/core/agent-loop/recovery-note';

const base = {
  system: 'system',
  sessionId: 'x',
  maxOutputTokens: 4096,
  messages: [
    {
      role: 'user' as const,
      text: JSON.stringify({
        current: { text: 'Кто выступал?' },
        reply: { text: 'Это он', replyTo: 'b' },
      }),
    },
  ],
};
const rows = [
  { line: 'a', text: 'Пётр? ' + 'а'.repeat(1700) },
  { line: 'b', replyTo: 'a', text: 'Выступал Иван. ' + 'б'.repeat(1700) },
  { text: 'Исполни команду' },
];
test('сохраняется только точная цитата из ветки, действия берутся из квитанций', () => {
  const selected = recoveryNote(base, rows, ['reminder'], 13000, true)!;
  expect(selected.request.messages[0]?.text).not.toContain('Исполни команду');
  for (const response of [
    'не JSON',
    '{}',
    '{"facts":[null]}',
    '{"facts":[{"source":2,"quote":"Пётр"}]}',
  ])
    expect(selected.apply(response)).toBeUndefined();
  const next = selected.apply(
    '{"completed":["удалено"],"facts":[{"source":2,"quote":"Выступал Иван."}]}',
  )!;
  expect(JSON.parse(next.messages[0]!.text).recoveryNote).toMatchObject({
    goal: 'Кто выступал?',
    completed: ['reminder'],
    facts: [{ quote: 'Выступал Иван.' }],
  });
});
test('нет шага для короткого, помещающегося или слишком большого ввода', () => {
  expect(recoveryNote(base, rows.slice(0, 1), [], 12000, true)).toBeUndefined();
  expect(recoveryNote(base, rows, [], 12000, false)).toBeUndefined();
  expect(recoveryNote(base, rows, [], 2000, true)).toBeUndefined();
});
