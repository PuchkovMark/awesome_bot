import { openPublicPage } from '../public-page';
import {
  offerText,
  readOffer,
  sameProductLink,
  type ProductLink,
  type ProductOffer,
} from '../products';
import { safeLabel } from './searxng';
import { avitoListing } from './avito';
import { taggedReviews } from './ozon';
import { offerIdentity } from './yandex-market';
import { wbDetails } from './wildberries';
import type { CardResult, MarketReader } from './types';

const blocked =
  /доступ ограничен|подтвердите,? что вы|введите код с картинки|captcha|access denied|ошибка 404|страница не найдена|не робот|войдите в аккаунт|обнаружена подозрительная активность|проверка браузера/iu;
const unrelatedPrice =
  /предоплат|аванс|в месяц|в день|за месяц|за килограмм|за час|\/мес|рассрочк|оптова|плат[её]ж|купон|кешб[еэ]к|цена от |стоимость от |бонус|доставк|старая цена|экономия|зач[её]ркнут/iu;
const labelled =
  /^(?:(?:обычная )?цена|стоимость|без карты|по карте|с картой|с кошельком|продавец|город|регион|вариант|память|комплектация|доставка|состояние|в наличии|есть в продаже|нет в наличии|нет в продаже|распродан|закончился|уценка|б\/у|скидка)(?:\s|:|$)/iu;

function fromLines(
  link: ProductLink,
  title: string,
  lines: readonly string[],
): ProductOffer | undefined {
  const headings = lines.filter(
    (line, index) =>
      labelled.test(line) ||
      (/^\d[\d ]{0,10}\s*(?:₽|руб|RUB)/iu.test(line) &&
        !unrelatedPrice.test(lines[index - 1] ?? '')),
  );
  const fields = headings.filter(
    (line) => !unrelatedPrice.test(line) && !/\d[.,]\d+\s*(?:₽|руб|RUB)/iu.test(line),
  );
  const offer = readOffer(link.url, title, fields.join('\n') || title);
  const identity = offerIdentity(link, lines);
  if (!offer || !identity) return;
  if (link.marketplace === 'avito') return avitoListing(link, lines, offer);
  if (!safeLabel(title)) return;
  if (offer.seller && !safeLabel(offer.seller)) delete offer.seller;
  if (offer.city && !safeLabel(offer.city)) delete offer.city;
  if (offer.variant && !safeLabel(offer.variant)) delete offer.variant;
  if (offer.delivery && !safeLabel(offer.delivery)) delete offer.delivery;
  const facts = lines
    .filter((line) =>
      /^(?:цвет|бренд|модель|объём|размер|вкус|количество|тип|серия|производитель|материал|вес)\s*:/iu.test(
        line,
      ),
    )
    .map((line) => safeLabel(line, 82))
    .filter(Boolean)
    .slice(0, 8);
  if (
    !offer.seller ||
    !offer.city ||
    !offer.variant ||
    offer.available === false ||
    (link.marketplace === 'yandex_market' && (!identity.offerId || !identity.sku)) ||
    ['продавец', 'регион|город', 'вариант|память|комплектация'].some(
      (label) =>
        new Set(lines.filter((l) => new RegExp('^(?:' + label + ')\\s*:', 'iu').test(l))).size > 1,
    )
  ) {
    delete offer.price;
    delete offer.conditionalPrice;
    delete offer.payment;
  }
  return { ...offer, ...identity, evidence: 'card', ...(facts.length && { facts }) };
}
export async function loadMarketCard(
  link: ProductLink,
  read: MarketReader,
  signal: AbortSignal,
): Promise<CardResult> {
  const same = (url: URL) => sameProductLink(link, url);
  const page = await openPublicPage(read, link.url, signal, same);
  if (signal.aborted) return { failure: 'denied' };
  if (page.kind !== 'ok') {
    if (
      link.marketplace === 'wildberries' &&
      page.kind === 'unavailable' &&
      !new URL(link.url).search
    ) {
      const offer = await wbDetails(link, read, signal);
      if (offer) return { offer, text: offer.facts?.join('; ') ?? '', reviews: [] };
    }
    return { failure: ('reason' in page && page.reason) || page.kind };
  }
  if (!same(new URL(page.url))) return { failure: 'redirect' };
  const text = offerText(page.text);
  if (!text || blocked.test(page.title + ' ' + text.slice(0, 1200)))
    return { failure: 'unavailable' };
  const lines = text
    .split(/[\n;|]/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const title = page.title || lines[0]!;
  const offer = fromLines(link, title, lines);
  if (!offer) return { failure: 'unavailable' };
  return {
    offer,
    text: offer.facts?.join('; ') ?? '',
    reviews: link.marketplace === 'avito' ? [] : taggedReviews(lines, offer.sku ?? link.id),
  };
}
