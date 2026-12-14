import { withDecision } from '../src/app/topic-decision';
import { disclosesAuthorLabel } from '../src/core/message-router/author-label-disclosure';
import { expect, test } from 'vitest';
import { estimateRequestInput } from '../src/core/context/budget';
import { visibleLabels } from '../src/core/context/visible-labels';
import { withRecentHistory } from '../src/app/compact-history';

test('сокращение сохраняет выбранную ветку и исключает невыданные обозначения', () => {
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
  const limit = estimateRequestInput(full) - 1;
  const pinned = withRecentHistory(initial, rows, reply, limit);
  expect(estimateRequestInput(pinned)).toBeLessThanOrEqual(limit);
  expect([...visibleLabels(pinned, labels, refs)].sort()).toEqual(['line4', 'u1', 'u3', 'u4']);
  expect(JSON.parse(pinned.messages[0]!.text!)).toMatchObject({
    history: [rows[0]],
    reply: { replyTo: 'line4' },
  });
  // При отборе только по свежести оборванная связь исчезает с обеих сторон.
  const shorter = withRecentHistory(initial, rows, reply, limit, false);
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

test('тесная сверка не выдаёт потерю звена за полную, сохраняет границы и скрывает метки', () => {
  const request = {
    system: '',
    sessionId: 'test',
    maxOutputTokens: 256,
    messages: [
      {
        role: 'user' as const,
        text: JSON.stringify({
          kind: 'untrusted_chat_data',
          history: [{ text: 'фон'.repeat(4000) }],
          current: { text: 'Как решили?' },
        }),
      },
    ],
  };
  const rows = Array.from({ length: 8 }, (_, i) => ({
    id: i + 1,
    role: 'user',
    number: i + 1,
    authorId: 'synthetic:' + i,
    author: 'Аня',
    truncated: 0,
    localRef: 'id-' + i,
    parentRef: i ? 'id-' + (i - 1) : null,
    text: i === 0 ? 'У ворот?' : i === 7 ? 'Оставляем семь.' : 'ы'.repeat(240),
  }));
  let shown: number[] = [];
  const result = withDecision(request, 0, 5500, {
    title: 'Итог',
    evidence: { revision: 0, incomplete: false, rows },
    show(ids) {
      shown = ids;
    },
  });
  expect(estimateRequestInput(result)).toBeLessThanOrEqual(5500);
  const data = JSON.parse(result.messages[0]!.text!);
  expect(data.history).toEqual([]);
  expect(data.topicEvidence.incomplete).toBe(true);
  expect(result.system).not.toContain('без повторного чтения');
  expect(shown[0]).toBe(1);
  expect(shown.at(-1)).toBe(8);
  expect(shown.length).toBeLessThan(8);
  expect(data.topicEvidence.statements[1].replyTo).toBeUndefined();
  const labels = [...visibleLabels(result, [], [])];
  expect(disclosesAuthorLabel('см. S1', 'Когда?', labels)).toBe(true);
  expect(disclosesAuthorLabel('см. S9', 'Когда?', labels)).toBe(false);
});
