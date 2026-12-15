// Вымышленные публикации. Одинаковые снимки используются для всех трёх вариантов.
export const cutoff = '2026-12-15T12:00:00Z';
export const dayStart = '2026-12-14T21:00:00Z';
export const origin = 'https://press.example';
export const feedUrl = origin + '/updates.xml';
export const outlet = 'Городской вестник';
const morning = '2026-12-15T07:00:00Z';
const before = '2026-12-14T20:59:59Z';
const after = '2026-12-15T12:00:01Z';
type Item = {
  fact: string;
  topic: string;
  city: string;
  event: string;
  published: string;
};
const local = (
  fact: string,
  topic: string,
  event = morning,
  published = event,
  city = 'Воронеж',
): Item => ({ fact, topic, event, published, city });
export const stories = {
  bridge: local('Мост перекрыли для ремонта', 'мост', dayStart),
  copy: local('Мост перекрыли для ремонта', 'мост', dayStart, morning),
  old: local('Сменился маршрут автобуса', 'транспорт', before, morning),
  station: local('Открыли платформу', 'транспорт'),
  other: local('Открыли другой мост', 'мост', morning, morning, 'Воронеж, Сумская область'),
  future: local('Открыли новый вокзал', 'транспорт', after),
  timetable: local('Объявили проезд с 16 часов', 'мост'),
  correction: local('Опровергли проезд с 16 часов', 'мост', cutoff),
  launch: local('Опубликовали программу запуска', 'космос', morning, morning, ''),
  delay: local('Пуск перенесли на пятницу', 'космос', cutoff, cutoff, ''),
  noDate: local('Назначили следующий запуск', 'космос', morning, '', ''),
  tram: local('Открыли новую остановку', 'трамвай'),
  stale: local('Восстановили движение', 'трамвай', before),
  closed: local('Закрытая статья', 'транспорт'),
} as const;
export type Story = keyof typeof stories;
type Scenario = {
  query: string;
  city: string;
  topic: string;
  listed: Story[];
  feed: Story[];
  reference: Story[];
  discoverable: boolean;
};
export const scenarios = {
  voronezh: {
    query: 'Новости Воронежа сегодня',
    city: 'Воронеж',
    topic: '',
    listed: ['bridge', 'copy', 'old'],
    feed: ['station', 'bridge', 'other', 'future', 'closed'],
    reference: ['bridge', 'station'],
    discoverable: true,
  },
  space: {
    query: 'Новости космонавтики сегодня',
    city: '',
    topic: 'космос',
    listed: ['launch'],
    feed: ['delay', 'noDate', 'station'],
    reference: ['launch', 'delay'],
    discoverable: false,
  },
  follow: {
    query: 'Что нового по мосту в Воронеже',
    city: 'Воронеж',
    topic: 'мост',
    listed: ['bridge', 'timetable'],
    feed: ['correction', 'timetable', 'station', 'other'],
    reference: ['bridge', 'timetable', 'correction'],
    discoverable: true,
  },
  tram: {
    query: 'Воронеж трамвай за сегодня',
    city: 'Воронеж',
    topic: 'трамвай',
    listed: ['tram'],
    feed: ['tram', 'stale', 'old'],
    reference: ['tram'],
    discoverable: true,
  },
} satisfies Record<string, Scenario>;
export type ScenarioName = keyof typeof scenarios;
export const address = (id: Story) => origin + '/news/' + id;
export function article(id: Story) {
  const item = stories[id];
  if (id === 'closed') return '<input type="password">';
  // Явные поля в видимом тексте нужны для воспроизводимой оценки без вызова модели.
  return (
    '<meta property="og:title" content="' +
    item.fact +
    '"><article><p>' +
    [item.city || 'Россия', item.topic, item.event, item.fact, item.published].join(' • ') +
    '</p></article>'
  );
}
export const home =
  '<html><head><title>' +
  outlet +
  '</title><link rel="alternate" type="application/rss+xml" href="/updates.xml"></head></html>';
export function feed(items: readonly Story[]) {
  return (
    '<?xml version="1.0"?><rss version="2.0"><channel><title>' +
    outlet +
    '</title><link>' +
    origin +
    '/</link>' +
    items
      .map((id) => {
        const item = stories[id];
        return (
          '<item><title>' +
          item.fact +
          '</title><link>' +
          address(id) +
          '</link>' +
          (item.published
            ? '<pubDate>' + new Date(item.published).toUTCString() + '</pubDate>'
            : '') +
          '<description>Сведения уточняются</description></item>'
        );
      })
      .join('') +
    '</channel></rss>'
  );
}
