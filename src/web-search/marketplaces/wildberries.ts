import type { ProductOffer, ProductLink } from '../products';
import { cleanText } from '../public-page';
import { safeLabel } from './searxng';
import type { MarketReader } from './types';

// Проверенная схема размещения файлов WB. При изменении распределения
// останавливаемся на первом отказе. Перебора серверов и чужих номеров нет.
const volumeEnds = [
  143, 287, 431, 719, 1007, 1061, 1115, 1169, 1313, 1601, 1655, 1919, 2045, 2189, 2405, 2621, 2837,
  3053, 3269, 3485, 3701, 3917, 4133, 4349, 4565, 4877, 5189, 5501, 5813, 6125, 6437, 6749, 7061,
  7373, 7685, 7997, 8309, 8741, 9173, 9605,
];
export function wbFiles(id: string) {
  if (!/^[1-9]\d{0,8}$/u.test(id)) return;
  const value = Number(id);
  const volume = Math.floor(value / 100000);
  const basket = volumeEnds.findIndex((end) => volume <= end) + 1;
  if (!basket) return;
  const base =
    'https://basket-' +
    String(basket).padStart(2, '0') +
    '.wbbasket.ru/vol' +
    volume +
    '/part' +
    Math.floor(value / 1000) +
    '/' +
    id +
    '/info/';
  return { facts: base + 'ru/card.json', history: base + 'price-history.json' };
}
async function json(read: MarketReader, url: string, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) return;
  const response = await read(url, {
    signal,
    bytes: 480000,
    types: (type) => /^application\/json(?:;|$)/iu.test(type),
    redirect: () => false,
  });
  if (
    response.kind !== 'ok' ||
    response.url !== url ||
    !/^application\/json(?:;|$)/iu.test(response.type)
  )
    return;
  try {
    return JSON.parse(response.body.toString('utf8'));
  } catch {
    return;
  }
}
const important =
  /^(?:ISBN(?:\/ISSN)?|Год выпуска|Количество страниц|Модель|Цвет|Комплектация|Материал|Размер|Объем встроенной памяти(?: \(Гб\))?|(?:Суммарный )?объем оперативной памяти(?: \(Гб\))?)$/iu;
export async function wbDetails(
  link: ProductLink,
  read: MarketReader,
  signal: AbortSignal,
): Promise<ProductOffer | undefined> {
  if (link.marketplace !== 'wildberries') return;
  const files = wbFiles(link.id);
  if (!files) return;
  const data = (await json(read, files.facts, signal)) as Record<string, unknown> | undefined;
  if (
    !data ||
    String(data.nm_id) !== link.id ||
    typeof data.imt_name !== 'string' ||
    signal.aborted
  )
    return;
  const title = safeLabel(data.imt_name);
  if (!title) return;
  const facts: string[] = [];

  if (Array.isArray(data.options))
    for (const option of data.options) {
      if (
        typeof option?.name !== 'string' ||
        typeof option.value !== 'string' ||
        !important.test(option.name)
      )
        continue;
      const value =
        /^ISBN/iu.test(option.name) && /^[\dX-]{10,18}$/iu.test(option.value)
          ? option.value
          : safeLabel(option.value, 80);
      if (value) facts.push(cleanText(option.name, 56) + ': ' + value);
      if (facts.length === 12) break;
    }
  return {
    title,
    url: link.url,
    productId: link.id,
    evidence: 'specifications',
    facts,
    checkedAt: new Date().toISOString(),
  };
}
export async function wbHistory(link: ProductLink, read: MarketReader, signal: AbortSignal) {
  if (link.marketplace !== 'wildberries' || new URL(link.url).search) return;
  const files = wbFiles(link.id);
  if (!files) return;
  const data = await json(read, files.history, signal);
  if (!Array.isArray(data) || signal.aborted) return;
  let latest = 0;
  let rubles = 0;
  for (const row of data) {
    const dt = row?.dt;
    const kopecks = row?.price?.RUB;
    if (
      !Number.isSafeInteger(dt) ||
      dt < 946684800 ||
      dt * 1000 > Date.now() ||
      !Number.isSafeInteger(kopecks) ||
      kopecks <= 0
    )
      continue;
    if (dt > latest) {
      latest = dt;
      rubles = kopecks / 100;
    } else if (dt === latest && rubles !== kopecks / 100) rubles = 0;
  }
  if (latest && rubles) return { date: new Date(latest * 1000).toISOString().slice(0, 10), rubles };
}
