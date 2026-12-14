import { applyTopicEdit } from '../../src/storage/conversation-topics';
import { chat, fixture } from './application-response-fixture';

type App = Awaited<ReturnType<typeof fixture>>;
export const moduleDecision = 'Мы всё согласовали. Решено построить только опытный модуль.';
export const pauseDecision = 'Всё-таки отложили проект до марта.';
export const projectQuestion = 'Чем закончился проект «Облачный город»? Где строим и что мешает?';
export const meetingQuestion = 'Так где и во сколько мы в итоге встречаемся?';
export async function post(
  f: App,
  id: string,
  text: string,
  author = 42,
  reply?: string,
  name = 'Максим',
) {
  return (
    await f.storage.messages.append(f.scope, {
      chatId: chat,
      messageId: id,
      userId: `vk:${author}` as const,
      authorName: name,
      role: 'user',
      text,
      isGroupChat: true,
      timestamp: f.start - 5000,
      ...(reply && { replyToMessageId: reply }),
    })
  ).id;
}
export function distract(f: App, n = 320) {
  f.db
    .prepare(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) SELECT ?,'noise-'||i,'vk:57','Света','user','Куплю чай.',? FROM n",
    )
    .run(n, chat, f.start - 1000);
}
export function hide(f: App, id: number) {
  f.db
    .prepare(
      "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES ('hide',?,?,'vk:43','event',0)",
    )
    .run(chat, f.scope.generation);
  f.db.prepare("INSERT INTO personal_hidden_messages VALUES (?,'hide',1)").run(id);
}
export async function project(
  f: App,
  paused: boolean,
  actual = false,
  alternative?: string,
  card = true,
) {
  const place = await post(f, '101', 'В атмосфере Венеры на высоте 55 км.');
  const idea = await post(f, '102', 'Давайте построим там «Облачный город»!', 41, '101', 'Аня');
  const detail = await post(f, '103', 'Нужна защита от кислотных капель.', 42, '102');
  const first = await post(f, '104', paused ? moduleDecision : pauseDecision, 42, '103');
  const last = await post(
    f,
    '105',
    alternative ?? (paused ? pauseDecision : moduleDecision),
    43,
    '104',
    'Лена',
  );
  const status = actual ? last : first;
  if (card) {
    const edit = applyTopicEdit(
      f.db,
      f.scope,
      status,
      {
        action: 'create',
        topic: 0,
        revision: 0,
        title: 'Облачный город',
        incoming: [
          { key: 'где', value: 'Венера, 55 км', before: null, sources: [place, idea] },
          { key: 'проблема', value: 'нужна защита от кислоты', before: null, sources: [detail] },
          {
            key: 'статус',
            value: paused === actual ? 'отложили до марта' : 'утверждён только опытный модуль',
            before: null,
            sources: [status],
          },
        ],
        outgoing: [],
        evidence: [place, idea, detail],
      },
      false,
    );
    if (!edit || typeof edit !== 'object') throw Error('Нет темы');
  }
  distract(f);
  await post(f, '106', '«Облачный город» — кафе у вокзала.', 47, undefined, 'Маша');
  return last;
}
export async function meeting(f: App, n = 320, withdraw = false) {
  await post(f, '501', 'О встрече: предлагаю северные ворота. Подойдёт?');
  const when = await post(f, '502', 'Да, в семь вечера.', 43, '501', 'Анна');
  if (withdraw) hide(f, when);
  if (n) distract(f, n);
}

export async function namesakes(f: App, parent = '101') {
  await post(
    f,
    '101',
    'Выбираем место для пикника: 1 — пруд, 2 — сосновый бор.',
    41,
    undefined,
    'Саша',
  );
  await post(f, '102', 'Варианты кинозала: 1 — центр, 2 — вокзал.', 42, undefined, 'Саша');
  await post(f, '103', 'Кто кормит кота завтра?', 41, undefined, 'Саша');
  const choice = await post(f, '104', 'Мне там нравится второй вариант.', 43, parent, 'Аня');
  await post(f, '105', 'Я насыплю ему корм.', 45, '103', 'Ира');
  await post(f, '106', 'Там и встретимся.', 43, '104', 'Аня');
  return choice;
}
