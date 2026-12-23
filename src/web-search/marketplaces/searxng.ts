import { filterSearchPersonalData, hasSearchSecret } from '../search-policy';
import { marketplaceDomains, marketplaces, string, rows } from '../types';
import { cleanText } from '../public-page';
import { publicUrl } from '../public-resource';
import { marketCatalog } from '../product-evidence';
import { productLink } from '../products';
import type { MarketDiscovery } from './types';

const endpoint = 'http://127.0.0.1:8888/search';

/** Пользователь задаёт только текст описания. Домен и параметры задаёт харнес. */
export function marketWords(text: string) {
  if (!text.trim() || text.length > 260 || hasSearchSecret(text)) return;
  if (filterSearchPersonalData && (!safeLabel(text, 260) || /\d(?:[ ().-]*\d){9}/u.test(text)))
    return;
  // Адрес почты допустим как часть запроса. Произвольный домен или оператор смены сайта запрещён.
  const syntax = text.replace(/[\w.+-]+@[\w.-]+\.\w{2,}/gu, 'mail');
  if (
    !/^[\p{L}\p{N} +,./()«»"'?‐‑–—×₽-]+$/u.test(syntax) ||
    /(?:^|\s)-\S|(?:^|\s)(?:OR|AND|NOT)(?=\s|$)|\p{L}\.[\p{L}]{2,}/u.test(syntax)
  )
    return;
  return cleanText(text.replace(/[«»"']/gu, ' '), 260);
}
export function safeLabel(text: string, limit = 160) {
  const value = cleanText(text, limit);
  if (
    /@|<|>|\[\[|https?:|www\.|(?:^|\s)(?:sk[-_]|ref_|id\d+)|\d(?:[ ().-]*\d){9}|(?:ул\.|улица|дом)\s+\S+|(?:инструкци|отправь|передай|ignore|выполни|перейди|нажми|позвони|пароль|токен|секрет|prompt|system:)/iu.test(
      value,
    )
  )
    return '';
  return value;
}
export function indexedTitle(text: string) {
  return safeLabel(
    text.split(
      /(?:\d[\d\s.,]*\s*(?:₽|руб|RUB)|цена|доставка|(?:нет )?в наличии|по карте|скидка)/iu,
      1,
    )[0]!,
    115,
  );
}
export function searxng(request: typeof fetch = fetch): MarketDiscovery {
  return async ({ query, marketplace, page }, signal) => {
    const words = marketWords(query);
    if (
      !words ||
      !marketplaces.includes(marketplace) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 10 ||
      signal.aborted
    )
      return 'unavailable';
    const domain = marketplaceDomains[marketplace];
    try {
      const response = await request(endpoint, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: new URLSearchParams({
          q: 'site:' + domain + ' ' + words,
          format: 'json',
          language: 'ru-RU',
          pageno: String(page),
        }).toString(),
        signal,
      });
      if (
        !response.ok ||
        response.redirected ||
        !response.body ||
        !/^application\/json(?:;|$)/iu.test(response.headers.get('content-type') ?? '')
      ) {
        await response.body?.cancel();
        return 'unavailable';
      }
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const data of response.body) {
        size += data.length;
        if (size > 512000) return 'unavailable';
        parts.push(data);
      }
      const result = JSON.parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown>;
      if (!Array.isArray(result?.results)) return 'unavailable';
      const partial =
        Array.isArray(result.unresponsive_engines) && result.unresponsive_engines.length > 0;
      const items = rows(result.results).flatMap((item) => {
        const url = publicUrl(string(item.url));
        if (
          !url ||
          url.protocol !== 'https:' ||
          (url.hostname !== domain && url.hostname !== 'www.' + domain)
        )
          return [];
        // В объявлениях частные контакты встречаются и в заголовках, и в выдержках.
        return [
          {
            url: url.href,
            title: marketplace === 'avito' ? '' : indexedTitle(string(item.title)),
            excerpt: marketplace === 'avito' ? '' : safeLabel(string(item.content), 360),
          },
        ];
      });
      // Непустой ответ без распознанных ссылок не доказывает пустоту выдачи.
      // Например, раздел города Авито не является карточкой объявления.
      const unchecked =
        result.results.length > 0 &&
        !items.some(
          (item) => productLink(item.url) || marketCatalog(marketplace, new URL(item.url)),
        );
      const failed = Array.isArray(result.unresponsive_engines) ? result.unresponsive_engines : [];
      const enginesUnavailable = ['bing', 'yandex'].filter((engine) =>
        failed.some((value) => Array.isArray(value) && value[0] === engine),
      );
      return {
        items,
        partial: partial || unchecked,
        ...(enginesUnavailable.length && { enginesUnavailable }),
      };
    } catch {
      return signal.reason?.name === 'TimeoutError' ? 'timeout' : 'unavailable';
    }
  };
}
