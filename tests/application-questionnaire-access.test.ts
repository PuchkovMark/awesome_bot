import { expect, test } from 'vitest';
import { readMemberCard } from '../src/app/cabinet-member-card';
import { legacyQuestionnaire } from '../src/core/questionnaires/legacy-template';
import { privateQuestionnaireViewHint } from '../src/core/questionnaire/text';
import { seedLegacyQuestionnaireRestriction } from './helpers/questionnaire-upgrade';
import {
  answer,
  chat,
  standardFixture as fixture,
  mention,
  peer,
  until,
} from './helpers/application-response-fixture';

type App = Awaited<ReturnType<typeof fixture>>;
const hobby = 'Чем увлекаетесь?';
const hidden = 'Какой факт скрыть?';
const skipped = 'Что пропустить?';

function setup(hold = false) {
  return fixture({
    active: true,
    hold,
    uploadDocument: async () => 'doc-314_58',
    greetings: { members: [41, 42, 43, 73] },
  });
}

async function fill(app: App, { large = false, held = false } = {}) {
  const secret = large ? 'Длинный ответ ' + 'я'.repeat(1750) : 'Личный факт';
  const privateQuestion = large ? 'Вторая часть ' + 'я'.repeat(500) : hidden;
  app.db
    .prepare(
      'INSERT INTO questionnaire_revisions(chat_id,generation,revision,questions,created_at) VALUES(?,?,2,?,?)',
    )
    .run(chat, app.scope.generation, JSON.stringify([hobby, skipped, privateQuestion]), app.start);
  await until(() =>
    expect(
      app.db
        .prepare("SELECT status FROM chat_participants WHERE chat_id=? AND user_id='vk:41'")
        .pluck()
        .get(chat),
    ).toBe('present'),
  );
  app.complete.mockResolvedValueOnce({
    kind: 'complete',
    text: JSON.stringify({ 1: 'Шахматы', 2: null, 3: secret }),
    usage: { input: 50, output: 30 },
  });
  app.at(1_000);
  app.submit('/анкета');
  if (held) {
    await until(() => expect(app.holds).toHaveLength(1));
    app.holds[0]!.release();
  }
  await until(() =>
    expect(
      app.db.prepare('SELECT state FROM questionnaire_progress WHERE chat_id=?').pluck().get(chat),
    ).toBe('active'),
  );
  app.at(2_000);
  const input = app.submit(`Пенёк, шахматы? Шахматы. ${secret}.`);
  if (held) {
    await until(() => expect(app.holds).toHaveLength(2));
    app.holds[1]!.release();
    await completion(app);
  }
  return input;
}

function values(app: App) {
  return app.storage.profileFacts.read(app.scope, 'vk:41').facts.map(({ value }) => value);
}

function introductions(app: App) {
  return app.sends.filter(
    ({ text }) => text.startsWith('Знакомьтесь,') || text.startsWith('Представление участника'),
  );
}

async function completion(app: App) {
  await until(() =>
    expect(
      app.sends.some((row) =>
        row.text.startsWith('Анкета сохранена частично. Записано полей — 2.'),
      ),
    ).toBe(true),
  );
  return app.sends.find((row) =>
    row.text.startsWith('Анкета сохранена частично. Записано полей — 2.'),
  )!;
}

test('публичные ответы доступны сразу и после перезапуска, прежние команды доступа ничего не меняют', async () => {
  const app = await setup();
  try {
    await until(() =>
      expect(
        app.db.prepare("SELECT status FROM chat_participants WHERE user_id='vk:41'").pluck().get(),
      ).toBe('present'),
    );
    app.at(500);
    expect(await requestView(app, '/анкета показать @id41', 42)).toBe('Анкета не заполнена');
    const sent = app.sends.length;
    await fill(app);
    await completion(app);
    expect(values(app)).toEqual(['Шахматы', 'Личный факт']);
    expect(app.sends.slice(sent).map(({ text }) => text)).toEqual([
      expect.stringContaining('Ваш ответ увидят участники этой беседы.'),
      expect.stringContaining(
        'Анкета сохранена частично. Записано полей — 2. Можно дополнить по номеру',
      ),
    ]);
    const previous = await completion(app);
    app.db
      .prepare('UPDATE questionnaire_progress SET legacy_access_prompt_id=? WHERE chat_id=?')
      .run(previous.conversation_message_id, chat);
    await app.journaled(app.submit('Закрыть', 41, previous));
    await app.journaled(app.submit('/анкета закрыть'));
    expect(await requestView(app, '/анкета показать @id41', 42)).toContain('Шахматы');
    await app.restart(true);
    expect(values(app)).toEqual(['Шахматы', 'Личный факт']);
    expect(introductions(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

async function requestView(app: App, text: string, user: number, destination = peer) {
  const count = app.sends.length;
  app.submit(text, user, undefined, destination);
  let output = '';
  await until(() => {
    output =
      app.sends
        .slice(count)
        .find(({ peer_id, text }) => peer_id === destination && text.startsWith('Анкета'))?.text ??
      '';
    expect(output).not.toBe('');
  });
  return output;
}

test('участник с ID беседы открывает, исправляет и читает анкеты после перезапуска', async () => {
  const app = await fixture({ active: true, greetings: { members: [41, peer, 73] } });
  try {
    const view = (user: number, subject: number) =>
      requestView(app, '/анкета показать @id' + subject, user);
    await until(() =>
      expect(
        app.db
          .prepare('SELECT status FROM chat_participants WHERE chat_id=? AND user_id=?')
          .pluck()
          .get(chat, chat),
      ).toBe('present'),
    );
    expect(await view(41, peer)).toBe('Анкета не заполнена');
    expect(await view(peer, 41)).toBe('Анкета не заполнена');
    await fill(app);
    await completion(app);
    expect(await view(peer, 41)).toContain('Шахматы');
    app.at(3000);
    app.submit('/анкета', peer);
    await until(() =>
      expect(
        app.db
          .prepare('SELECT state FROM questionnaire_progress WHERE chat_id=? AND user_id=?')
          .pluck()
          .get(chat, chat),
      ).toBe('active'),
    );
    app.complete.mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({ 1: 'Футбол', 2: null, 3: null }),
    });
    app.at(4000);
    const input = app.submit('Пенёк, Футбол.', peer);
    await app.published(input);
    expect(await view(41, peer)).toContain('Футбол');
    app.at(5000);
    app.submit('/анкета изменить', peer);
    await until(() => expect(app.sends.at(-1)?.text).toContain('1. ' + hobby));
    app.submit('1 Плавание', peer, app.sends.at(-1)!);
    await until(() => expect(app.sends.at(-1)?.text).toContain('№ 1 сохранён'));
    await app.restart(true);
    app.replay(input);
    const updated = await view(41, peer);
    expect(updated).toContain('Плавание');
    expect(updated).not.toContain('Футбол');
    expect(await view(peer, 41)).toContain('Шахматы');
    expect(await requestView(app, '/анкета показать ' + chat + ' @id' + peer, 41, 41)).toBe(
      updated,
    );
    app.setMembers([41, 73]);
    app.membership('chat_kick_user', peer, peer);
    await until(() => expect(app.storage.profileFacts.read(app.scope, chat).facts).toEqual([]));
    expect(await view(41, peer)).toBe('Анкета недоступна.');
  } finally {
    await app.close();
  }
});

test('беседа и проверенная личка показывают только ответы анкеты, доступные получателю', async () => {
  const app = await setup();
  const stranger = '/анкета [id41|Тёзка]';
  const fromGroup = `/анкета показать ${chat} [id41|Участник]`;
  const initial = `Анкета

${hobby}
Шахматы`;
  const edited = `${initial}

${hidden}
Новый ответ`;
  try {
    app.name(41, 'Саша', 'Иванов');
    app.name(42, 'Саша', 'Иванов');
    const original = await fill(app);
    await completion(app);
    expect(await requestView(app, stranger, 42)).toContain('Шахматы');
    expect(await requestView(app, '/анкета [id42|Тёзка]', 43)).toBe('Анкета не заполнена');
    expect(await requestView(app, '/анкета показать [id41|Тёзка]', 43)).toContain('Шахматы');
    app.at(3_000);
    const list = await ownProfile(app);
    expect(list.text).toContain('/анкета изменить');
    expect(list.text).not.toContain('/скрыть');
    app.db
      .prepare("UPDATE profile_command_positions SET visibility='unknown' WHERE position=2")
      .run();
    for (const command of ['/скрыть 2', '/исправить 2 Закрытый текст']) {
      const before = app.sends.length;
      app.submit(command, 41, list, 41);
      await until(() =>
        expect(app.sends.slice(before)).toContainEqual(
          expect.objectContaining({
            peer_id: 41,
            text: 'Чтобы исправить ответ анкеты, отправьте /анкета изменить в беседе.',
          }),
        ),
      );
      expect(values(app)).toEqual(['Шахматы', 'Личный факт']);
    }

    app.at(5_000);
    seedLegacyQuestionnaireRestriction(app.db, app.scope, 'vk:41', 3, app.start + 4_000);
    expect(await requestView(app, `/анкета показать ${chat}`, 41, 41)).toBe(initial);
    expect(await requestView(app, stranger, 42)).toBe(initial);
    app.submit('/анкета изменить');
    await until(() =>
      expect(app.sends.some((row) => row.text.includes('3. ' + hidden))).toBe(true),
    );
    const edit = app.sends.find((row) => row.text.includes('3. ' + hidden))!;
    app.submit('3 Новый ответ', 41, edit);
    await until(() =>
      expect(app.sends.some((row) => row.text.includes('№ 3 сохранён'))).toBe(true),
    );
    expect(await requestView(app, `/анкета показать ${chat}`, 41, 41)).toBe(edited);
    expect(await requestView(app, stranger, 42)).toBe(edited);
    expect(await requestView(app, stranger, 43)).toBe(edited);
    app.submit('/анкета показать', 41, undefined, 41);
    await until(() => expect(app.sends.at(-1)?.text).toBe(privateQuestionnaireViewHint));
    expect(await requestView(app, `/анкета показать vk:${peer + 1} @id41`, 41, 41)).toBe(
      'Анкета недоступна.',
    );
    for (const who of [42, 73, 52]) {
      const before = app.sends.length;
      const expected = who === 52 ? 'Анкета недоступна.' : edited;
      expect(await requestView(app, fromGroup, who, who)).toBe(expected);
      expect(app.sends.slice(before).filter((row) => row.peer_id === who)).toEqual([
        expect.objectContaining({ text: expected }),
      ]);
    }
    expect(app.complete).toHaveBeenCalledTimes(1);
    expect(
      app.db
        .prepare('SELECT purpose FROM messages WHERE chat_id=? AND platform_message_id=?')
        .pluck()
        .get(chat, String(original)),
    ).toBe('service_notice');

    app.at(6_000);
    app.setMembers([41, 73]);
    app.membership('chat_kick_user', 42, 42);
    await until(() =>
      expect(
        app.db
          .prepare("SELECT status FROM chat_participants WHERE chat_id=? AND user_id='vk:42'")
          .pluck()
          .get(chat),
      ).toBe('left'),
    );
    expect(await requestView(app, fromGroup, 42, 42)).toBe('Анкета недоступна.');
    app.setMembers([73]);
    app.membership('chat_kick_user', 41, 41);
    await until(() => expect(values(app)).toEqual([]));
    expect(await requestView(app, stranger, 73)).toBe('Анкета недоступна.');
  } finally {
    await app.close();
  }
});

test('выход автора во время выдачи не даёт отправить файл ответов в беседу', async () => {
  const app = await setup(true);
  try {
    await fill(app, { large: true, held: true });
    await completion(app);
    app.at(3_000);
    app.submit('/анкета показать @id41', 42);
    await until(() => expect(app.holds).toHaveLength(3));
    const before = app.sends.length;
    app.setMembers([42, 73]);
    app.membership('chat_kick_user', 41, 41);
    await until(() => expect(values(app)).toEqual([]));
    app.holds[2]!.release();
    await app.holds[2]!.finished;
    expect(app.sends.slice(before)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('изменение публичного ответа защищает устаревшую карточку в готовящемся ответе модели', async () => {
  const app = await setup();
  const finishing = Promise.withResolvers<void>();
  const useCard = {
    kind: 'tool_calls' as const,
    calls: [
      {
        name: 'participant_card',
        id: 'card',
        arguments: JSON.stringify({ ref: 'current' }),
      },
    ],
    usage: { input: 5, output: 2 },
    text: null,
  };
  try {
    await fill(app);
    await completion(app);
    app.at(4_000);
    app.complete.mockResolvedValueOnce(useCard).mockImplementationOnce(async (request) => {
      expect(request.messages.find((message) => message.role === 'tool')?.text).toContain(
        'Шахматы',
      );
      await finishing.promise;
      return { ...answer, text: 'Прежняя карточка с шахматами' };
    });
    const event = app.submit(mention);
    await until(() => expect(app.complete).toHaveBeenCalledTimes(3));
    app.submit('/анкета изменить');
    await until(() =>
      expect(app.sends.some(({ text }) => text.includes('3. ' + hidden))).toBe(true),
    );
    app.submit(
      '1 Шашки',
      41,
      app.sends.find(({ text }) => text.includes('3. ' + hidden))!,
    );
    await until(() =>
      expect(app.sends.some(({ text }) => text.includes('№ 1 сохранён'))).toBe(true),
    );
    finishing.resolve();
    await app.trace(event);
    expect(app.sends.some(({ text }) => text === 'Прежняя карточка с шахматами')).toBe(false);
  } finally {
    finishing.resolve();
    await app.close();
  }
});

async function ownProfile(app: App) {
  app.submit('/профиль', 41);
  let list: App['sends'][number] | undefined;
  await until(() => {
    list = app.sends.find(({ peer_id, text }) => peer_id === 41 && text.startsWith('Профиль в'));
    expect(list).toBeDefined();
  });
  return list!;
}

test('старые команда и квитанция о представлении не отправляют ответ и не заполняют новую анкету', async () => {
  const app = await setup();
  try {
    await fill(app);
    const old = await completion(app);
    app.db
      .prepare(
        `INSERT INTO questionnaire_presentations(chat_id,generation,user_id,attempt,prompt_message_id)
      SELECT chat_id,generation,user_id,attempt,? FROM questionnaire_progress WHERE chat_id=? AND user_id='vk:41'`,
      )
      .run(old.conversation_message_id, chat);
    await app.restart(true);
    app.at(3_000);
    app.submit('/анкета', 42);
    const status = () =>
      app.db
        .prepare("SELECT state FROM questionnaire_progress WHERE chat_id=? AND user_id='vk:42'")
        .pluck()
        .get(chat);
    await until(() => expect(status()).toBe('active'));
    const sent = app.sends.length;
    for (const id of [
      app.submit('/анкета представить', 41),
      app.submit('Представить', 41, old),
      app.submit('Не представлять', 42, old),
    ])
      await app.journaled(id);
    expect(status()).toBe('active');
    expect(app.sends).toHaveLength(sent);
    expect(introductions(app)).toEqual([]);
    expect(app.complete).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});

test.each(['номера', 'вопросы и ответы'])(
  'команда на оригинал даёт автору и участнику одну карточку со всеми 16 ответами — %s',
  async (format) => {
    const app = await setup();
    try {
      const values = Array.from(
        { length: 16 },
        (_, index) => 'Значение ' + (index + 1).toString().padStart(2, '0'),
      );
      app.at(1000);
      const source = app.submit(
        legacyQuestionnaire.questions
          .map(({ position, text }, i) =>
            format === 'номера'
              ? `${position}. ${values[i]}`
              : `${position}. ${text}\nОтвет: ${values[i]}`,
          )
          .join('\n'),
        41,
      );
      await app.journaled(source);
      app.at(4000);
      const save = app.submit('Пенёк, сохрани эту анкету', 42, app.message(source));
      await app.published(save);
      expect(
        app.db.prepare('SELECT count(*) FROM submitted_questionnaire_fields').pluck().get(),
      ).toBe(16);
      expect(
        app.db
          .prepare(
            'SELECT f.value FROM submitted_questionnaire_fields s JOIN profile_facts f ON f.id=s.fact_id ORDER BY f.id',
          )
          .pluck()
          .all(),
      ).toEqual(values);
      app.at(7000);
      const self = await requestView(app, '/анкета показать', 41);
      app.at(10000);
      const peerView = await requestView(app, '/анкета показать @id41', 42);
      const pairs = legacyQuestionnaire.questions.map(({ text, position }) => ({
        question: text,
        answer: values[position - 1]!,
      }));
      const card = readMemberCard(
        app.storage,
        'vk:42',
        {
          operation: 'member_card',
          user: 'vk:41',
          chatId: app.scope.chatId,
          generation: app.scope.generation,
          view: 'owner',
          period: 'today',
          offset: 0,
        },
        true,
        Date.now(),
      );
      expect(card?.profile.pairs).toEqual(pairs);
      for (const text of [self, peerView])
        for (const { question, answer } of pairs) {
          expect(text).toContain(question);
          expect(text.split(answer)).toHaveLength(2);
        }
      app.at(13000);
      expect(await requestView(app, '/анкета показать', 42)).toBe('Анкета не заполнена');
      expect(app.db.prepare('SELECT * FROM questionnaire_progress').all()).toHaveLength(0);
    } finally {
      await app.close();
    }
  },
);
