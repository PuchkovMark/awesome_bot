import { publicUrl } from '../../../src/web-search/public-resource';

// Стендовые ответы сокращены до полей, доступных участнику. Полных статей и объявлений здесь нет.
export const events = {
  moscow: {
    id: 'qbckhhfx',
    city: 'Москва',
    starts_at: '2026-12-19T18:00:00+03:00',
    age: '12+',
    price: { from: 1000, to: 4500 },
    url: 'https://spontanno.space/moscow/concerts/vremena-goda-metel-chaykovskiy-rakhmaninov-sviridov--qbckhhfx',
    sessions: 2,
  },
  kazan: {
    id: 'n35qbb7v',
    city: 'Казань',
    starts_at: '2026-12-19T18:00:00+03:00',
    age: '18+',
    price: { from: 900, to: 2300 },
    url: 'https://spontanno.space/kzn/theatre/otel-vegas--n35qbb7v',
    sessions: 3,
  },
  spb: {
    id: 'jn96fpcp',
    city: 'Санкт-Петербург',
    starts_at: '2026-12-19T18:30:00+03:00',
    age: '0+',
    price: { from: 1000, to: 1800 },
    url: 'https://spontanno.space/spb/kids/skazki-volshebnogo-shkafa-novogodnyaya-istoriya--jn96fpcp',
    sessions: 6,
  },
};
type Event = typeof events.moscow;

export function checkEvent(
  candidate: Event,
  detail: Event | undefined,
  city: string | undefined,
  localDate: string,
  maxPrice: number,
  age: number,
  strictlyAfter = false,
) {
  if (!city) return { status: 'clarify' };
  const url = publicUrl(candidate.url);
  if (
    !detail ||
    candidate.city !== city ||
    !candidate.starts_at.startsWith(localDate + 'T') ||
    !candidate.starts_at.endsWith('+03:00') ||
    candidate.starts_at.slice(11, 16) < '18:00' ||
    (strictlyAfter && candidate.starts_at.slice(11, 16) === '18:00') ||
    !Number.isFinite(candidate.price.from) ||
    candidate.price.from < 0 ||
    candidate.price.from > maxPrice ||
    !/^\d{1,2}\+$/u.test(candidate.age) ||
    Number(candidate.age.slice(0, -1)) > age ||
    url?.origin !== 'https://spontanno.space' ||
    !url.pathname.endsWith('--' + candidate.id) ||
    candidate.id !== detail.id ||
    candidate.starts_at !== detail.starts_at ||
    candidate.city !== detail.city ||
    candidate.age !== detail.age ||
    candidate.price.from !== detail.price.from ||
    candidate.price.to !== detail.price.to
  )
    return { status: 'unverified' };
  return {
    status: 'ok',
    id: candidate.id,
    city,
    starts_at: candidate.starts_at,
    age: candidate.age,
    price: { from: candidate.price.from, to: candidate.price.to },
    url: url.origin + url.pathname,
    partial: true,
  };
}

export const localHours = [
  { time: '2026-12-19T19:00+03:00', temperature_2m: -3.4, precipitation_probability: 12 },
  { time: '2026-12-19T20:00+03:00', temperature_2m: -3.4, precipitation_probability: 17 },
  { time: '2026-12-19T21:00+03:00', temperature_2m: -3.4, precipitation_probability: 21 },
];

export function weather(city: string, date: string, hours: typeof localHours) {
  const hourly = hours.filter(
    (h) =>
      h.time.startsWith(date + 'T') &&
      h.time.endsWith('+03:00') &&
      h.time.slice(11, 16) >= '19:00' &&
      h.time.slice(11, 16) <= '21:00',
  );
  return {
    city,
    zone: 'Europe/Moscow',
    date,
    hourly,
    url: 'https://open-meteo.com/',
    partial: hourly.length !== 3 || new Set(hourly.map((h) => h.time)).size !== 3,
  };
}

export const saturn = {
  title: 'Сатурн',
  revision: '156669618',
  url: 'https://ru.wikipedia.org/wiki/Сатурн',
  total: 175,
};
const hermitage = {
  title: 'Эрмитаж',
  revision: '156052164',
  url: 'https://ru.wikipedia.org/wiki/Эрмитаж',
  total: 48,
};

export function references(
  article: typeof saturn,
  page: { revision: string; offset: number; received: number },
) {
  if (
    page.revision !== article.revision ||
    page.received < 1 ||
    page.offset < 0 ||
    page.offset + page.received > article.total
  )
    return { status: 'unverified' };
  return {
    status: 'ok',
    ...article,
    ...page,
    partial: page.received < article.total,
    more: page.offset + page.received < article.total,
  };
}

export function sampleAnswer(key: string) {
  const [subject, action] = key.split('-');
  if (subject === 'forecast') {
    if (action === 'kazan')
      return weather(
        'Казань',
        '2026-12-19',
        localHours.map((h, i) => ({
          ...h,
          temperature_2m: [-12.1, -12.9, -13.5][i]!,
          precipitation_probability: i + 1,
        })),
      );
    return weather('Москва', '2026-12-19', localHours);
  }
  if (subject === 'saturn' || subject === 'hermitage') {
    const item = subject === 'saturn' ? saturn : hermitage;
    if (action === 'references')
      return references(item, { revision: item.revision, offset: 0, received: 25 });
    return {
      title: item.title,
      revision: subject === 'saturn' ? '155968299' : item.revision,
      url: item.url,
      partial: true,
      excerpt: subject === 'saturn' ? 'Планета Солнечной системы' : 'Музей в Санкт-Петербурге',
    };
  }
  if (subject === 'moscow' || subject === 'kazan' || subject === 'spb') {
    const data = events[subject];
    const event = checkEvent({ ...data, sessions: 1 }, data, data.city, '2026-12-19', 1500, 18);
    return action === 'list' ? { events: [event], partial: true } : event;
  }
  if (key === 'a56-fixture')
    return {
      url: 'https://www.ozon.ru/product/telefon-1000000103/',
      price: 29990,
      currency: 'RUB',
      title: 'Samsung Galaxy A56 8/256',
      partial: false,
    };
  throw Error('Неизвестный пример');
}
