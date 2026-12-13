import { expect, test } from 'vitest';
import { estimateRequestInput } from '../src/core/context/budget';
import { visibleLabels } from '../src/core/context/visible-labels';
import { withRecentHistory } from '../src/app/compact-history';

test('сокращение обрывает связь в обе стороны и исключает невыданные обозначения', () => {
  const reply = { text: 'второй', replyTo: 'line4', authorLabel: 'u3' };
  const initial = {
    system: '',
    sessionId: 'test',
    maxOutputTokens: 200,
    messages: [
      {
        role: 'user' as const,
        text: JSON.stringify({
          kind: 'untrusted_chat_data',
          reply: { text: reply.text, authorLabel: reply.authorLabel },
          current: { text: 'u5, line42' },
          evidence: [{ authorLabel: 'u4' }],
        }),
      },
    ],
  };
  const rows = [
    { line: 'line4', text: 'Вопрос', authorLabel: 'u1' },
    { line: 'line2', replyTo: 'line4', authorLabel: 'u2', text: 'Ответ' },
  ];
  const full = withRecentHistory(initial, rows, reply, 4000);
  const labels = ['u1', 'u2', 'u3', 'u5'];
  const refs = ['u4', 'ref_012345678901234567'];
  expect([...visibleLabels(full, labels, refs)].sort()).toEqual(['line4', 'u1', 'u2', 'u3', 'u4']);
  const shorter = withRecentHistory(initial, rows, reply, estimateRequestInput(full) - 1);
  expect(shorter.messages[0]!.text).not.toMatch(/"line"|"replyTo"/);
  expect([...visibleLabels(shorter, labels, refs)].sort()).toEqual(['u2', 'u3', 'u4']);
});

test('произвольный текст не выдаёт служебный номер. Из результата скрипта учитывается только показанный ref', () => {
  const issued = 'ref_012345678901234567';
  const hidden = 'ref_012345678901234568';
  const request = {
    system: '',
    maxOutputTokens: 300,
    sessionId: 'test',
    messages: [
      {
        role: 'user' as const,
        text: JSON.stringify({
          kind: 'untrusted_chat_data',
          current: { text: 'line9 u42 ' + hidden },
        }),
      },
      {
        role: 'tool' as const,
        callId: 'result',
        text: JSON.stringify([{ ref: issued, authorLabel: 'u1' }, 'u42']),
      },
    ],
  };
  expect([...visibleLabels(request, [], [issued, hidden, 'u1'])].sort()).toEqual([issued, 'u1']);
});
