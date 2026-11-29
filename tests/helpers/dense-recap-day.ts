import type { Database } from 'better-sqlite3';

export const denseRecapDate = Date.UTC(2026, 10, 29, 9);
export const denseRecapFacts = [
  'Выбрали зал Б для общей встречи 27 ноября.',
  'Я принесу ключ от зала Б.',
  'Исправление даты встречи: переносим с 27 на 28 ноября, зал прежний.',
] as const;

export function seedDenseRecapDay(db: Database, chatId: string) {
  const authors = ['Лев', 'Нина', 'Ира', 'Олег', 'Ася', 'Пётр'];
  const conversation = [
    'Смотрю фотографии с репетиции.',
    'На снимках видны декорации у входа.',
    'Мне понравился цвет занавеса.',
    'Как слышно голоса в последних рядах?',
    'Слышно хорошо, даже с края.',
    'Перебираю фотографии для общей папки.',
    'На афише ещё есть место для рисунка.',
    'Макет лежит рядом с фотографиями.',
    'Обсуждаем оформление входа.',
    'Эти цвета подходят к декорациям.',
    'На общем снимке хорошо видно сцену.',
  ];
  const insert = db.prepare(
    "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,?,?,'user',?,?)",
  );
  db.transaction(() => {
    for (let i = 0; i < 1430; i++) {
      let author = i % authors.length;
      let text = conversation[i % conversation.length]!;
      if (i % 6 === 1 && i < 228 * 6) text = '👍';
      if (i === 0) text = denseRecapFacts[0];
      if (i === 714) {
        author = 2;
        text = denseRecapFacts[1];
      }
      if (i === 1429) {
        author = 0;
        text = denseRecapFacts[2];
      }
      insert.run(
        chatId,
        'dense-' + i,
        'vk:' + (41 + author),
        authors[author],
        text,
        Date.UTC(2026, 10, 28, 5) + i * 32_000,
      );
    }
  })();
}
