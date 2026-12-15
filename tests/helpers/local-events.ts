// Стенд 186. Здесь нет ключей, сетевых соединений или регистрации у поставщика.
import { publicUrl } from '../../src/web-search/public-resource';
import { webSearch } from '../../src/web-search/search';
import { type forecast, listings } from '../fixtures/search-mcp/voronezh';

export type Listing = (typeof listings)[number];
export const localDay = '2026-12-19';
const city = 'Воронеж';
const zone = 'Europe/Moscow';

export function localHours(response: typeof forecast) {
  if (
    response.timezone !== zone ||
    response.utc_offset_seconds !== 10800 ||
    response.hourly_units.time !== 'iso8601' ||
    response.hourly_units.temperature_2m !== '°C' ||
    response.hourly_units.precipitation_probability !== '%'
  )
    return [];
  const { time, temperature_2m, precipitation_probability } = response.hourly;
  return time.flatMap((label, index) => {
    const temperature = temperature_2m[index];
    const chance = precipitation_probability[index];
    if (
      !/^2026-12-19T(?:[01]\d|2[0-3]):00$/u.test(label) ||
      time.indexOf(label) !== time.lastIndexOf(label) ||
      temperature === undefined ||
      !Number.isFinite(temperature) ||
      chance === undefined ||
      !Number.isInteger(chance) ||
      chance < 0 ||
      chance > 100
    )
      return [];
    const local = label + ':00+03:00';
    const end = Date.parse(local);
    return [{ local, temperature, chance, from: end - 3_600_000, to: end }];
  });
}

export interface Source {
  id: string;
  city: string;
  starts: string;
  url: string;
  title: string;
  age?: string;
  cancelled?: boolean;
  indoors?: boolean;
  address?: string;
  // Цена именно этого сеанса у организатора, отдельно от «от» в каталоге.
  exactRub?: number;
}
const sites = {
  kon: 'https://konisveta.ru/voronezh/',
  nik: 'https://nikitincenter.ru/',
  kot: 'https://kottheatre.ru/',
  st: 'https://standupvoronezh.ru/',
  kam: 'https://chambervrn.ru/events/day/2026-12-19',
};
// Ручное сопоставление по официальным афишам. ID связывает две строки стенда,
// он не был найден на сайте организатора. Из нескольких показов берём проверенный.
const sessions: [string, keyof typeof sites, string, string, string?][] = [
  ['6dkr27v9', 'kon', 'Кони света', '19T12:00', '0+'],
  ['rqg3e00e', 'kot', 'Двое голых мужчин', '19T18:00', '18+'],
  ['6vt07zne', 'nik', 'Здравствуй, прабабушка', '19T18:00', '16+'],
  ['gxhw70st', 'nik', 'Розенкранц и Гильденстерн мертвы', '19T18:00', '16+'],
  ['q04kthe6', 'nik', 'Домашняя ёлка', '20T11:00', '4+'],
  ['3n3bwm9j', 'kot', 'Что делать, если вас хотят съесть на завтрак', '20T13:00', '16+'],
  ['axjagv5v', 'nik', 'Клара Милич', '20T18:00', '16+'],
  ['4ymq91vf', 'kot', 'У каждого свои недостатки', '20T18:00', '16+'],
  ['7sge0n7m', 'kot', 'Волшебник еловой горы', '19T12:00', '3+'],
  ['fcpcejmn', 'nik', 'Двенадцатая ночь', '20T18:00', '12+'],
  ['8pvcsep0', 'st', 'Пьяная импровизация', '19T22:00'],
  ['3bmjje8k', 'st', 'Большой открытый микрофон', '19T17:00'],
  ['qmx3k6vm', 'kam', 'Провинциальные анекдоты', '19T18:00'],
];

export const sources = new Map<string, Source>(
  sessions.map(([id, site, title, slot, age]) => [
    id,
    {
      id,
      title,
      city,
      starts: '2026-12-' + slot + ':00+03:00',
      url: sites[site],
      ...(age && { age }),
    },
  ]),
);

export function agrees(event: Listing, origin: Source | undefined) {
  const url = publicUrl(event.url);
  return (
    !!origin &&
    !origin.cancelled &&
    event.id === origin.id &&
    event.city === city &&
    origin.city === city &&
    !event.all_day &&
    event.starts_at === origin.starts &&
    url?.origin === 'https://spontanno.space' &&
    url.pathname.startsWith('/voronezh/') &&
    url.pathname.endsWith('--' + event.id) &&
    listings.some((row) => row.id === event.id && row.url === url.href) &&
    origin.url === sources.get(event.id)?.url &&
    origin.title === sources.get(event.id)?.title
  );
}

export function offer(
  event: Listing,
  origin: Source | undefined,
  weather: ReturnType<typeof localHours>,
  minutes: number,
) {
  const verified =
    origin && agrees(event, origin) && origin.starts.startsWith(localDay + 'T')
      ? origin
      : undefined;
  const start = verified ? Date.parse(verified.starts) : 0;
  const end = start + minutes * 60_000;
  const hours = weather.filter((h) => h.from < end && h.to > start).sort((a, b) => a.from - b.from);
  const continuous =
    !!verified &&
    minutes > 0 &&
    hours.length > 0 &&
    hours[0]!.from <= start &&
    hours.at(-1)!.to >= end &&
    hours.every((h, i) => !i || h.from === hours[i - 1]!.to);
  const price = verified?.exactRub;
  const withinBudget =
    price !== undefined && Number.isSafeInteger(price) && price >= 0 && price <= 1000;
  const venue =
    verified?.indoors === true && !!verified.address && /^\d{1,2}\+$/u.test(verified.age ?? '');
  return {
    status: withinBudget && venue && continuous ? 'matched' : 'partial',
    date: verified?.starts,
    link: verified?.url,
    age: verified?.age,
    dayForecast:
      !verified && weather.length
        ? weather.map(({ local, chance }) => ({ local, chance }))
        : undefined,
    room: verified?.indoors,
    address: verified?.address,
    rub: withinBudget ? price : undefined,
    lowerBound: verified ? event.from : undefined,
    // Осадки за предшествующий час. До и после интервала ничего не предполагаем.
    probabilities: hours.map((h) => h.chance),
    note: !verified
      ? 'Нет подтверждения сеанса'
      : !withinBudget
        ? 'Цена до 1000 ₽ не подтверждена'
        : !venue
          ? 'Уточните помещение, адрес или возрастное ограничение'
          : !continuous
            ? 'Не хватает прогноза на время сеанса'
            : 'Наличие мест проверьте у организатора',
  };
}

// Существующий webSearch получает известную страницу либо пустую выдачу.
// Имитируется получение URL и нормализованного фрагмента с сайта без вызова платного API.
export async function regularWeb(source: Source | undefined) {
  let queries = 0;
  let pages = 0;
  const excerpt = source ? [source.title, source.city, source.starts].join(' ') : '';
  const session = webSearch({
    serper: async () => {
      queries++;
      return source ? [{ url: source.url, title: source.title, excerpt }] : [];
    },
    read: async (url) => {
      pages++;
      if (!source || url !== source.url) return { kind: 'denied' };
      return { kind: 'ok', url, type: 'text/html', body: Buffer.from('<p>' + excerpt + '</p>') };
    },
  })(new AbortController().signal, () => true);
  const { found } = await session.search({
    query: city + ' 19–20 декабря ' + (source?.title ?? 'афиша'),
    kind: 'facts',
  });
  const exact =
    !!source && found.some((item) => item.url === source.url && item.excerpt.includes(excerpt));
  return { queries, pages, exact };
}
