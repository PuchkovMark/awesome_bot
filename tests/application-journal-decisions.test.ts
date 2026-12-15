import { test, expect } from 'vitest';
import { toolCall } from './helpers/application-chat-actions';
import { answer, fixture, mention } from './helpers/application-response-fixture';
import {
  distract,
  project,
  post,
  namesakes,
  projectQuestion,
  meeting,
  meetingQuestion,
  pauseDecision,
  moduleDecision,
  hide,
} from './helpers/group-decisions';

type App = Awaited<ReturnType<typeof fixture>>;

// Выбор операции на первом ходе задаёт тест. Поиск, повторное чтение
// и проверку при публикации выполняет само приложение.
function chooseDiscussion(f: App, query: { subject: string } | { context: 'meeting' }) {
  f.complete.mockResolvedValueOnce(toolCall('history_discussion', query));
}

function afterDiscussion(f: App) {
  expect(f.complete.mock.calls).toHaveLength(2);
  const initial = f.complete.mock.calls[0]![0];
  const request = f.complete.mock.calls[1]![0];
  expect(initial.tools?.map((tool) => tool.name)).toContain('history_discussion');
  expect(JSON.parse(initial.messages[0]!.text!).topicEvidence).toBeUndefined();
  const reply = request.messages.find(
    (message) => message.role === 'tool' && message.callId === 'history_discussion',
  );
  expect(JSON.parse(reply!.text!)).toMatchObject({ status: 'available' });
  expect(request.tools?.map((tool) => tool.name) ?? []).not.toContain('respond_topic');
  return request;
}

test.each([true, false])(
  'после выбора чтения журнала нельзя открыть тему принудительным вызовом, корректный запрос=%s',
  async (valid) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      await meeting(f);
      const forged = 'Встречу перенёс, карточку записал.';
      f.complete
        .mockResolvedValueOnce(toolCall('history_discussion', valid ? { context: 'meeting' } : {}))
        .mockResolvedValueOnce(
          toolCall('respond_topic', {
            title: 'Встреча',
            answer: forged,
            changes: [{ key: 'время', value: 'девять', before: '' }],
          }),
        )
        .mockResolvedValueOnce(answer);
      const id = f.submit(mention + ' ' + meetingQuestion, 48);
      const result = await f.trace(id, 15000);
      expect(f.db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
      expect(f.db.prepare('SELECT count(*) FROM topic_messages').pluck().get()).toBe(0);
      expect(f.sends.map((s) => s.text)).not.toContain(forged);
      expect(result.payload.tools.map((tool) => tool.outcome)).toEqual([
        valid ? 'success' : 'denied',
        'denied',
      ]);
      expect(f.complete.mock.calls[1]![0].tools?.map((t) => t.name) ?? []).not.toContain(
        'respond_topic',
      );
    } finally {
      await f.close();
    }
  },
);

test.each(['old', 'active', 'pause', 'confirmed', 'hidden', 'revoke', 'suggestion', 'objection'])(
  'позднее решение, вариант %s',
  async (mode) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      const paused = mode === 'pause' || mode === 'confirmed';
      const alternative =
        mode === 'suggestion'
          ? 'Может, построим модуль?'
          : mode === 'objection'
            ? 'Я против паузы.'
            : undefined;
      const last = await project(f, paused, mode === 'active' || mode === 'confirmed', alternative);
      if (mode === 'hidden') hide(f, last);
      await f.restart(true);
      const before = f.db.prepare('SELECT * FROM conversation_topics').all();
      let input = '';
      chooseDiscussion(f, { subject: 'Облачный город' });
      f.complete.mockImplementationOnce(async (req) => {
        const data = JSON.parse(req.messages[0]!.text!);
        input = JSON.stringify(data.topicEvidence ?? null);
        if (mode === 'revoke') hide(f, last);
        return {
          ...answer,
          text:
            input.includes(moduleDecision) && !paused ? 'Утвердили модуль.' : 'До марта отложили.',
        };
      });
      const id = f.submit(mention + ' ' + projectQuestion, 48);
      await f.trace(id, 15000);
      afterDiscussion(f);
      expect(input).toContain('Венеры');
      expect(input).not.toContain('кафе');
      expect(input).toContain(paused ? moduleDecision : pauseDecision);
      if (mode === 'hidden') expect(input).not.toContain(moduleDecision);
      else expect(input).toContain(alternative ?? (paused ? pauseDecision : moduleDecision));
      if (mode === 'revoke') expect(f.sends.map((s) => s.text)).not.toContain('Утвердили модуль.');
      else {
        expect(f.sends[0]?.text).toBe(
          paused || alternative || mode === 'hidden' ? 'До марта отложили.' : 'Утвердили модуль.',
        );
        expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
      }
      expect(f.db.prepare('SELECT * FROM conversation_topics').all()).toEqual(before);
    } finally {
      await f.close();
    }
  },
);
test('видимую встречу можно пересказать за один ход без дополнительного чтения', async () => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    await meeting(f, 0);
    const text = 'У северных ворот в семь вечера.';
    f.complete.mockResolvedValueOnce({ ...answer, text });
    const id = f.submit(mention + ' ' + meetingQuestion, 48);
    const trace = await f.trace(id, 14000);
    expect(f.complete.mock.calls).toHaveLength(1);
    expect(trace.payload.tools).toEqual([]);
    const data = JSON.parse(f.complete.mock.calls[0]![0].messages[0]!.text!);
    expect(data.topicEvidence).toBeUndefined();
    expect(data.history).toHaveLength(2);
    expect(data.history[0].text).toContain('северные ворота');
    expect(data.history[1]).toMatchObject({
      text: 'Да, в семь вечера.',
      replyTo: data.history[0].line,
    });
    expect(f.db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
    expect(f.sends.at(-1)).toMatchObject({ text, reply_message: { conversation_message_id: id } });
  } finally {
    await f.close();
  }
});

test.each([0, 1, 320, -1])('естественный вопрос о встрече, фон %i', async (n) => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    await meeting(f, Math.abs(n) || 0, n < 0);
    chooseDiscussion(f, { context: 'meeting' });
    await f.trace(f.submit(mention + ' ' + meetingQuestion, 48), 14000);
    const request = afterDiscussion(f);
    const messages = JSON.stringify(request.messages);
    expect(messages).toContain('северные ворота');
    if (n < 0) expect(messages).not.toContain('в семь вечера');
    else expect(messages).toContain('в семь вечера');

    if (n === 0 || n === 1) {
      expect(JSON.parse(request.messages[0]!.text!).topicEvidence).toBeUndefined();
      expect(messages.match(/северные ворота/gu)).toHaveLength(1);
      expect(messages.match(/Да, в семь вечера/gu)).toHaveLength(1);
    }
    expect(f.db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
  } finally {
    await f.close();
  }
});

test.each(['пауза', 'приняли', 'удалена', 'отзыв', 'изменение'])(
  'разговор без карточки — %s',
  async (mode) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      const last = await project(f, mode === 'пауза', false, undefined, false);
      if (mode === 'удалена') hide(f, last);
      await f.restart(true);
      const before = f.db.prepare('SELECT count(*) FROM topic_messages').pluck().get();
      const text =
        mode === 'пауза' || mode === 'удалена'
          ? 'До марта на паузе.'
          : 'Утвердили только опытный модуль.';
      chooseDiscussion(f, { subject: 'Облачный город' });
      f.complete.mockImplementationOnce(async () => {
        if (mode === 'отзыв') hide(f, last);
        if (mode === 'изменение')
          f.db.prepare("UPDATE messages SET text='Отбой' WHERE id=?").run(last);
        return { ...answer, text };
      });
      const id = f.submit(mention + ' ' + projectQuestion, 48);
      const result = await f.trace(id, 15000);
      const request = afterDiscussion(f);
      const data = JSON.parse(request.messages[0]!.text!);
      const statements = JSON.stringify(data.topicEvidence);
      expect(statements).toContain('Венер');
      expect(statements).toContain('55 км');
      expect(statements).toContain('кислотных');
      expect(statements).not.toContain('кафе');
      if (mode === 'удалена') expect(statements).not.toContain(moduleDecision);
      else
        expect(data.topicEvidence.statements.at(-1).text).toBe(
          mode === 'пауза' ? pauseDecision : moduleDecision,
        );
      expect(f.db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
      expect(f.db.prepare('SELECT count(*) FROM topic_messages').pluck().get()).toBe(before);
      if (mode === 'отзыв' || mode === 'изменение') {
        expect(result.payload.publication.status).not.toBe('delivered');
        expect(f.sends.map((r) => r.text)).not.toContain(text);
      } else {
        expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
        expect(f.sends[0]?.text).toBe(text);
      }
    } finally {
      await f.close();
    }
  },
  20000,
);

test.each(['видно', 'скрыто', 'отозвано', 'истекло'])(
  'поздний ответ и смена доступности — %s',
  async (mode) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      await meeting(f, 0);
      const middle = await post(f, '503', 'Может, в восемь?', 41, '502', 'Аня');
      await post(f, '504', 'Да, всем сказал, окончательно в восемь.', 42, '503');
      distract(f);
      if (mode === 'скрыто') hide(f, middle);
      if (mode === 'истекло') {
        f.db.prepare('UPDATE messages SET timestamp=1 WHERE id=?').run(middle);
        f.db.prepare('INSERT OR REPLACE INTO history_retention_policy VALUES(1,?)').run(86400000);
      }
      chooseDiscussion(f, { context: 'meeting' });
      f.complete.mockImplementationOnce(async () => {
        if (mode === 'отозвано') hide(f, middle);
        return {
          ...answer,
          text:
            mode === 'истекло' || mode === 'скрыто'
              ? 'У северных ворот, в семь.'
              : 'У северных ворот, в восемь.',
        };
      });
      const id = f.submit(mention + ' ' + meetingQuestion, 48);
      const trace = await f.trace(id, 15000);
      const data = JSON.parse(afterDiscussion(f).messages[0]!.text!);
      const statements = JSON.stringify(data.topicEvidence);
      if (mode === 'истекло' || mode === 'скрыто') expect(statements).not.toContain('всем сказал');
      else expect(statements).toContain('всем сказал');
      if (mode === 'отозвано') {
        expect(trace.payload.publication.status).not.toBe('delivered');
        expect(f.sends.map((r) => r.text)).not.toContain('У северных ворот, в восемь.');
      } else expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
      expect(f.db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
    } finally {
      await f.close();
    }
  },
);

test('встречу предложил сам Пенёк, ответ на четвёртом переходе', async () => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    await f.storage.messages.append(f.scope, {
      chatId: f.scope.chatId,
      userId: 'vk:bot',
      role: 'assistant',
      senderBot: true,
      authorName: 'Пенёк',
      messageId: '701',
      text: 'Встреча у фонтана?',
      timestamp: f.start - 6000,
      isGroupChat: true,
    });
    await post(f, '702', 'Да, в семь вечера.', 42, '701');
    await post(f, '703', 'А если в восемь?', 45, '702', 'Аня');
    await post(f, '704', 'Спросил остальных.', 42, '703');
    await post(f, '705', 'Решили в восемь.', 42, '704');
    distract(f);
    chooseDiscussion(f, { context: 'meeting' });
    const id = f.submit(mention + ' ' + meetingQuestion, 48);
    await f.trace(id, 15000);
    const data = JSON.parse(afterDiscussion(f).messages[0]!.text!);
    const rows = data.topicEvidence.statements;
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ bot: true, text: 'Встреча у фонтана?' });
    expect(rows[4]).toMatchObject({ text: 'Решили в восемь.', replyTo: rows[3].line });
    expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
  } finally {
    await f.close();
  }
});

test.each([
  ['Аня', 'Что слышно об этом?'],
  ['Аня', 'Что слышно о встрече?'],
  ['Аня', 'Что слышно о встрече на 19:00?'],
  ['Встречный', 'Есть новости?'],
])('основания встречи при фоне «%s — %s»', async (author, text) => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    await meeting(f);
    await post(f, '503', text, 41, undefined, author);
    chooseDiscussion(f, { context: 'meeting' });
    const id = f.submit(mention + ' ' + meetingQuestion, 48);
    await f.trace(id, 15000);
    const request = afterDiscussion(f);
    const data = JSON.parse(request.messages[0]!.text!);
    const rows = data.topicEvidence?.statements ?? [];
    const offer = rows.find((row: { text: string }) => row.text.includes('северные ворота'));
    expect(offer?.line).toBeTruthy();
    expect(rows).toContainEqual(
      expect.objectContaining({ text: 'Да, в семь вечера.', replyTo: offer.line }),
    );
    expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
    expect(f.db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
  } finally {
    await f.close();
  }
});

test('часы катка не заполняют скрытое время, а одинаковые слова остаются у двух авторов', async () => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    await meeting(f, 0, true);
    await post(f, '503', 'За встречу!', 41, '501', 'Аня');
    await post(f, '504', 'За встречу!', 44, '501', 'Вера');
    await post(f, '505', 'На каток еду в 20:00', 45);
    chooseDiscussion(f, { context: 'meeting' });
    const id = f.submit(mention + ' ' + meetingQuestion, 48);
    await f.trace(id, 15000);
    const data = JSON.parse(afterDiscussion(f).messages[0]!.text!);
    expect(JSON.stringify(data)).not.toContain('в семь вечера');
    const rows = data.topicEvidence?.statements ?? data.history;
    const offer = rows.find((r: { text: string }) => r.text.includes('северные ворота'));
    expect(offer.line).toBeTruthy();
    expect(
      rows
        .filter((r: { replyTo: string }) => r.replyTo === offer.line)
        .map((r: { author: string }) => r.author),
    ).toEqual(['Аня', 'Вера']);
    expect(JSON.stringify(data.topicEvidence ?? null)).not.toContain('20:00');
  } finally {
    await f.close();
  }
});

test.each(['101', '102', 'hidden'])('выбранный список у тёзок %s', async (key) => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    const choice = await namesakes(f, key === '102' ? '102' : '101');
    if (key === 'hidden') hide(f, choice);
    const id = f.submit(mention + ' Какое место выбрала Аня?', 46);
    await f.trace(id, 10000);
    const req = f.complete.mock.calls[0]![0];
    const rows = JSON.parse(req.messages.at(-1)!.text!).history as {
      text: string;
      line?: string;
      replyTo?: string;
      authorLabel?: string;
    }[];
    expect(rows[0]?.authorLabel).not.toBe(rows[1]?.authorLabel);
    const picked = rows.find((r) => r.text.includes('второй вариант'));
    if (key === 'hidden') expect(picked).toBeUndefined();
    else {
      expect(picked?.replyTo).toBeDefined();
      expect(picked?.replyTo).toBe(rows[key === '101' ? 0 : 1]?.line);
    }
    expect(req.system).toContain('тёзок');
    expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(id);
  } finally {
    await f.close();
  }
});

test('две стороны московской полуночи и собственное отправленное сообщение', async () => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    const midnight = Date.UTC(2026, 10, 22, 21);
    const old = await post(f, 'old', 'Вчера идём на каток.', 41);
    f.db.prepare('UPDATE messages SET timestamp=? WHERE id=?').run(midnight - 500, old);
    await f.storage.messages.append(f.scope, {
      chatId: f.scope.chatId,
      messageId: 'own',
      role: 'assistant',
      userId: 'vk:-314',
      authorName: 'Пенёк',
      isGroupChat: true,
      timestamp: midnight + 500,
      text: 'Вместо катка идём в театр.',
    });
    await f.trace(f.submit(mention + ' О чём ты писал сегодня?', 46), 12000);
    const request = f.complete.mock.calls[0]![0];
    const { history } = JSON.parse(request.messages.at(-1)!.text!);
    expect(request.system).toContain('календарные сутки');
    expect(JSON.stringify(history)).toContain('каток');
    expect(JSON.stringify(history)).toContain('театр');
    expect(history[1].bot).toBe(true);
  } finally {
    await f.close();
  }
});

test.each([
  [
    'Да, все согласны, окончательно в восемь вечера',
    'Да, все согласны, окончательно в восемь вечера',
  ],
  ['Нет, оставляем семь вечера', 'Нет, оставляем семь вечера'],
  ['', 'Может, вместо семи в восемь?'],
  ['другая ветка', 'Может, вместо семи в восемь?'],
])('развязка встречи за 320 строками — %s', async (outcome, expected) => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    await meeting(f, 0);
    await post(f, '503', 'Может, вместо семи в восемь?', 41, '502', 'Аня');
    await post(f, '504', 'А на каток во сколько?', 46);
    if (outcome)
      await post(
        f,
        '505',
        outcome === 'другая ветка' ? 'Да, все согласны, окончательно в восемь вечера' : outcome,
        42,
        outcome === 'другая ветка' ? '504' : '503',
      );
    distract(f);
    chooseDiscussion(f, { context: 'meeting' });
    const id = f.submit(mention + ' ' + meetingQuestion, 48);
    await f.trace(id, 15000);
    const data = JSON.parse(afterDiscussion(f).messages[0]!.text!);
    const rows = data.topicEvidence.statements;
    expect(data.topicEvidence.incomplete).toBe(false);
    expect(rows[0].text).toContain('северные ворота');
    expect(rows[1].text).toContain('в семь вечера');
    expect(rows.at(-1).text).toBe(expected);
    expect(rows).toHaveLength(outcome && outcome !== 'другая ветка' ? 4 : 3);
    for (let i = 1; i < rows.length; i++) expect(rows[i].replyTo).toBe(rows[i - 1].line);
    expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
  } finally {
    await f.close();
  }
});
