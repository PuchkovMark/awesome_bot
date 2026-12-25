import { expect, test, vi } from 'vitest';
import { answer, fixture, mention, until } from './helpers/application-response-fixture';
import type { LlmClient } from '../src/llm/types';
import { legacyQuestionnaire } from '../src/core/questionnaires/legacy-template';
import { questionnaireStore } from '../src/storage/questionnaire-store';
import { selectOwnProfile } from '../src/storage/profile-fact-selection';
import { seedLegacyQuestionnaireRestriction } from './helpers/questionnaire-upgrade';

const group = {
  greetings: { members: [41, 42] },
  limit: 25,
  threshold: 25,
  modelContextTokens: 32768,
};
const incomplete = { kind: 'incomplete' as const, text: '', usage: { input: 1, output: 256 } };
const start = 'дай мне анкету и запомни мои ответы';
const startAction = { ...answer, text: JSON.stringify({ action: 'formStart', evidence: start }) };

test.each([true, false])(
  'обрыв выбора действия, повтор распознал открытие анкеты %s',
  async (ok) => {
    const complete = vi
      .fn<LlmClient['complete']>()
      .mockResolvedValueOnce(incomplete)
      .mockResolvedValue(ok ? startAction : incomplete);
    const app = await fixture({ ...group, commandChoiceClient: { complete } });
    try {
      const id = app.submit(mention + ' ' + start);
      await app.published(id);
      await until(() => expect(complete).toHaveBeenCalledTimes(2));
      expect(complete.mock.calls[1]![0].maxOutputTokens).toBeGreaterThan(256);
      const active = () =>
        app.db
          .prepare("SELECT shown_message_id AS id FROM questionnaire_progress WHERE state='active'")
          .get();
      if (ok) {
        await until(() =>
          expect(active()).toMatchObject({ id: app.sends[0]?.conversation_message_id }),
        );
        expect(app.sends[0]?.text).toContain(legacyQuestionnaire.questions.at(-1)!.text);
      } else {
        expect(active()).toBeUndefined();
        expect(app.sends[0]?.text).toContain('уточни');
      }
      expect(app.complete).not.toHaveBeenCalled();
      expect(app.sends).toHaveLength(1);
    } finally {
      await app.close();
    }
  },
);

test('недопустимый выбор действия по анкете требует уточнения без вымышленного списка', async () => {
  const complete = vi.fn<LlmClient['complete']>().mockResolvedValue({
    ...answer,
    text: JSON.stringify({ action: 'formStart', evidence: 'несуществующий фрагмент' }),
  });
  const app = await fixture({ ...group, commandChoiceClient: { complete } });
  try {
    const input = app.submit('[club314|Пенёк] ' + start);
    await app.published(input);
    expect(app.sends.at(-1)?.text).toContain('уточни');
    expect(app.complete).not.toHaveBeenCalled();
    expect(app.db.prepare('SELECT * FROM questionnaire_progress').get()).toBeUndefined();
  } finally {
    await app.close();
  }
});

const lines = [
  '28',
  'Нина',
  'учусь',
  'дизайнер',
  'в поиске',
  'пять лет',
  'у озера',
  'чай',
  'пешие походы',
  'детективы',
  'джаз',
  'активный',
  'нейтрально',
  'да',
  'знакомств',
  'INTJ',
];
const mapped = {
  ...answer,
  text: JSON.stringify(Object.fromEntries(lines.map((value, i) => [i + 1, value]))),
};

test.each(['список', 'Пенёк, ', '[club314|Пенёк]\n'])(
  'все 16 строк из сообщения адресату %s записаны по порядку',
  async (address) => {
    const app = await fixture(group);
    try {
      app.at(1000);
      await app.published(app.submit('/анкета'));
      const list = app.sends.at(-1)!;
      await until(() =>
        expect(app.db.prepare('SELECT state FROM questionnaire_progress').get()).toMatchObject({
          state: 'active',
        }),
      );
      app.at(5000);
      app.complete.mockResolvedValueOnce(mapped);
      const reply = address === 'список';
      const id = app.submit(
        (reply ? '' : address) + lines.join('\n'),
        41,
        reply ? list : undefined,
      );
      await app.published(id);
      expect(
        app.db
          .prepare(
            'SELECT position,value FROM questionnaire_answer_facts a JOIN profile_facts f ON f.id=a.fact_id ORDER BY position',
          )
          .all(),
      ).toEqual(lines.map((value, i) => ({ position: i + 1, value })));
      expect(app.sends.at(-1)?.text).toContain('16');
      app.at(9000);
      await app.published(app.submit('/анкета показать'));
      for (const line of lines) expect(app.sends.at(-1)?.text).toContain(line);
    } finally {
      await app.close();
    }
  },
);

test.each([41, 42])(
  'сохранение 16 ответов автора %i по просьбе ответом на оригинал',
  async (author) => {
    const app = await fixture(group);
    try {
      const id = app.submit(lines.join('\n'), author);
      await app.journaled(id);
      app.complete.mockResolvedValueOnce(mapped);
      app.at(4000);
      await app.published(app.submit('[club314|Пенёк] сохрани эту анкету', 41, app.message(id)));
      expect(app.sends.at(-1)?.text).toContain('16');
      expect(
        app.db
          .prepare(
            "SELECT value FROM profile_facts WHERE user_id=? AND source_kind='self' ORDER BY id",
          )
          .pluck()
          .all('vk:' + author),
      ).toEqual(lines);
      expect(app.db.prepare('SELECT recorded FROM questionnaire_operations').get()).toEqual({
        recorded: 16,
      });
      app.at(11000);
      await app.published(app.submit('Пенёк, сохрани эту анкету', 42, app.message(id)));
      expect(app.sends.at(-1)?.text).toContain('Повторно');
      expect(app.complete).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  },
);

test.each([true, false])(
  'прежний обычный список без попытки, совпадение всех вопросов %s',
  async (matches) => {
    const app = await fixture(group);
    try {
      const questions = legacyQuestionnaire.questions.map((q) => q.position + '. ' + q.text);
      if (!matches) questions[2] = '3. Другой вопрос?';
      app.complete.mockResolvedValueOnce({ ...answer, text: questions.join('\n') });
      await app.published(app.submit(mention));
      const list = app.sends.at(-1)!;
      app.at(6000);
      app.complete.mockResolvedValueOnce(mapped);
      await app.published(app.submit(lines.join('\n'), 41, list));
      expect(
        app.db
          .prepare("SELECT value FROM profile_facts WHERE source_kind='self' ORDER BY id")
          .pluck()
          .all(),
      ).toEqual(matches ? lines : []);
      expect(app.db.prepare('SELECT * FROM questionnaire_progress').get()).toBeUndefined();
    } finally {
      await app.close();
    }
  },
);

test('удалённая команда и её повтор не сохраняют оригинал', async () => {
  const app = await fixture(group);
  try {
    const id = app.submit('Имя: Арина', 42);
    await app.journaled(id);
    const request = app.submit('/сохранить-анкету', 41, app.message(id));
    await app.journaled(request);
    app.replay(request);
    await app.emptyPoll();
    expect(app.db.prepare('SELECT * FROM questionnaire_operations').get()).toBeUndefined();
    expect(
      app.db.prepare("SELECT * FROM profile_facts WHERE source_kind='self'").get(),
    ).toBeUndefined();
  } finally {
    await app.close();
  }
});

const edit = (field: string) => ({
  ...answer,
  text: JSON.stringify({ action: 'formEdit', evidence: field }),
});
test.each([true, false])(
  'правка своей готовой анкеты, с уточнением после перезапуска %s',
  async (clarify) => {
    const request = 'измени в моей анкете город' + (clarify ? '' : ' на Казань');
    const complete = vi.fn<LlmClient['complete']>().mockResolvedValue(edit(request));
    const app = await fixture({ ...group, commandChoiceClient: { complete } });
    try {
      const source = app.submit('Город: Омск\nИмя: Лиза');
      await app.journaled(source);
      app.at(3000);
      await app.published(app.submit('Пенёк, сохрани эту анкету', 42, app.message(source)));
      app.at(6000);
      await app.published(app.submit('[club314|Пенёк] ' + request));
      if (clarify) {
        const prompt = app.sends.at(-1)!;
        expect(prompt.text).toContain('новым значением');
        await app.restart(true);
        app.at(9000);
        await app.published(app.submit('Казань', 41, prompt));
      }
      expect(app.sends.at(-1)?.text).toContain('исправлен');
      expect(
        app.db
          .prepare("SELECT count(*) FROM questionnaire_operations WHERE action='edit'")
          .pluck()
          .get(),
      ).toBe(1);
      app.at(12000);
      await app.published(app.submit('Пенёк, сохрани эту анкету', 42, app.message(source)));
      app.at(16000);
      await app.published(app.submit('/анкета показать'));
      expect(app.sends.at(-1)?.text).toContain('Казань');
      expect(app.sends.at(-1)?.text).toContain('Лиза');
      expect(app.sends.at(-1)?.text).not.toContain('Омск');
    } finally {
      await app.close();
    }
  },
);
test('исправление словами не открывает скрытый ответ при следующем просмотре', async () => {
  const request = 'измени в моей анкете пункт 8 на какао';
  const complete = vi.fn<LlmClient['complete']>().mockResolvedValue(edit(request));
  const app = await fixture({ ...group, commandChoiceClient: { complete } });
  try {
    await app.published(app.submit('/анкета'));
    const list = app.sends.at(-1)!;
    app.at(4000);
    app.complete.mockResolvedValueOnce(mapped);
    await app.published(app.submit(lines.join('\n'), 41, list));
    seedLegacyQuestionnaireRestriction(app.db, app.scope, 'vk:41', 8, app.start + 5000);
    app.at(8000);
    await app.published(app.submit('[club314|Пенёк] ' + request));
    expect(app.sends.at(-1)?.text).toContain('исправлен');
    expect(selectOwnProfile(app.db, app.scope, 'vk:41', Date.now())).toContainEqual(
      expect.objectContaining({ question: 'Кофе или чай?', value: 'какао', visibility: 'bot' }),
    );
    app.at(12000);
    await app.published(app.submit('/анкета показать @id41', 42));
    const view = app.sends.at(-1)?.text;
    expect(view).toContain('Нина');
    expect(view).not.toMatch(/какао|чай/iu);
  } finally {
    await app.close();
  }
});

test('дополнение пропущенного ответа по номеру не заменяет введённые поля', async () => {
  const request = 'дополни в моей анкете пункт 8 на кофе';
  const complete = vi.fn<LlmClient['complete']>().mockResolvedValue(edit(request));
  const app = await fixture({ ...group, commandChoiceClient: { complete } });
  try {
    await app.published(app.submit('/анкета'));
    const list = app.sends.at(-1)!;
    app.at(4000);
    app.complete.mockResolvedValueOnce({ ...mapped, text: mapped.text.replace('"чай"', 'null') });
    await app.published(app.submit(lines.with(7, '').join('\n'), 41, list));
    expect(app.sends.at(-1)?.text).toContain('по номеру — 8.');
    app.at(8000);
    await app.published(app.submit('[club314|Пенёк] ' + request));
    expect(app.sends.at(-1)?.text).toContain('исправлен');
    expect(
      app.db
        .prepare(
          'SELECT value FROM questionnaire_answer_facts a JOIN profile_facts f ON f.id=a.fact_id ORDER BY position',
        )
        .pluck()
        .all(),
    ).toEqual(lines.with(7, 'кофе'));
  } finally {
    await app.close();
  }
});

test('дополнение по номеру в готовой анкете связано с редакцией исходного списка', async () => {
  const request = 'дополни в моей анкете пункт 8 на кофе';
  const complete = vi.fn<LlmClient['complete']>().mockResolvedValue(edit(request));
  const app = await fixture({ ...group, commandChoiceClient: { complete } });
  try {
    const source = app.submit(lines.with(7, '—').join('\n'));
    await app.journaled(source);
    app.complete.mockResolvedValueOnce({ ...mapped, text: mapped.text.replace('"чай"', 'null') });
    app.at(3000);
    await app.published(app.submit('Пенёк, сохрани эту анкету', 42, app.message(source)));
    expect(app.sends.at(-1)?.text).toContain('по номеру — 8.');
    app.at(6000);
    await app.published(app.submit('[club314|Пенёк] ' + request));
    expect(app.sends.at(-1)?.text).toContain('исправлен');
    app.at(10000);
    await app.published(app.submit('/анкета показать'));
    expect(app.sends.at(-1)?.text).toContain('кофе');
    expect(app.sends.at(-1)?.text).toContain('Нина');
    const updated = legacyQuestionnaire.questions.map((q) =>
      q.position === 8 ? 'Что любишь читать?' : q.text,
    );
    questionnaireStore(app.storage).editQuestions(app.scope, updated, true, Date.now());
    app.at(14000);
    await app.published(app.submit('[club314|Пенёк] ' + request));
    expect(app.sends.at(-1)?.text).toContain('Анкета изменилась');
    expect(
      app.db
        .prepare("SELECT count(*) FROM questionnaire_operations WHERE action='edit'")
        .pluck()
        .get(),
    ).toBe(1);
  } finally {
    await app.close();
  }
});

test('уточнение интереса и дополнение пустого поля в подписанной анкете', async () => {
  const interest = 'замени в моей анкете хобби на бег';
  const city = 'дополни в моей анкете город на Омск';
  const complete = vi
    .fn<LlmClient['complete']>()
    .mockResolvedValueOnce(edit(interest))
    .mockResolvedValue(edit(city));
  const app = await fixture({ ...group, commandChoiceClient: { complete } });
  try {
    const source = app.submit('Хобби: лыжи\nХобби: шахматы\nГород: —');
    await app.journaled(source);
    app.at(3000);
    await app.published(app.submit('Пенёк, сохрани эту анкету', 42, app.message(source)));
    app.at(7000);
    await app.published(app.submit('[club314|Пенёк] ' + interest));
    const question = app.sends.at(-1)!;
    expect(question.text).toContain('несколько интересов');
    expect(question.text).not.toContain('лыжи');
    app.at(11000);
    await app.published(app.submit('лыжи', 41, question));
    expect(app.sends.at(-1)?.text).toContain('исправлен');
    app.at(14000);
    await app.published(app.submit('[club314|Пенёк] ' + city));
    expect(app.sends.at(-1)?.text).toContain('исправлен');
    app.at(18000);
    await app.published(app.submit('/анкета показать'));
    const view = app.sends.at(-1)?.text;
    for (const word of ['Омск', 'бег', 'шахматы']) expect(view).toContain(word);
    expect(view).not.toContain('лыжи');
  } finally {
    await app.close();
  }
});

test('подписанные ответы в текущем обращении сохраняются только в свою карточку', async () => {
  const app = await fixture(group);
  try {
    const id = app.submit('[club314|Пенёк] сохрани мою анкету\nИмя: Ольга\nГород: Киров');
    await app.published(id);
    expect(app.sends.at(-1)?.text).toContain('Записано полей — 2');
    expect(
      app.db
        .prepare('SELECT value FROM profile_facts WHERE user_id=? ORDER BY id')
        .pluck()
        .all('vk:41'),
    ).toEqual(['Ольга', 'Киров']);
    expect(
      app.db.prepare('SELECT recorded FROM questionnaire_operations WHERE request=source').get(),
    ).toEqual({ recorded: 2 });
  } finally {
    await app.close();
  }
});
