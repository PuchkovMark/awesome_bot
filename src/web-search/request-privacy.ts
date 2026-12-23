import {
  filterSearchPersonalData,
  hasPathSecret,
  hasSearchContact,
  hasSearchSecret,
} from './search-policy';
import { ozonVariables } from './ozon-card';
import type { PhotoProductGate } from './photo-product-query';
import { domainToUnicode } from 'node:url';
import { publicUrl } from './public-resource';
import { productLink } from './products';
import { productDesignations } from './product-designation';

const words = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const sensitiveFields =
  /^(?:author|authorLabel|authorName|addressForm|name|nickname|participant|participants|profile|profiles|facts|profileFacts|cards|profileCards|participantCards|chatPassport|chatSummaries|document|filename|fileName|passports?)$/iu;
const identifying =
  /[\p{Cc}\p{Cf}]|(?:^|[^\p{L}\p{N}])(?:u\d+|vk[:_]\d+|(?:id|club|doc|audio|photo|video)-?\d+(?:_\d+)?|ref_\w+|(?:sk|tvly)-\w+)(?![\p{L}\p{N}])|(?:^|\s)@[a-z\d_.]+/iu;
function segments(tokens: string[], size: number) {
  const out = [];
  for (let i = 0; i + size <= tokens.length; i++) out.push(tokens.slice(i, i + size).join(' '));
  return out;
}

/** Только на время одного хода. Проверка на границе провайдера повторяется при резерве. */
export function requestPrivacy(
  photo?: PhotoProductGate,
  author?: string,
  filter = filterSearchPersonalData,
) {
  const protectContext = filter || !!photo;
  const designation = protectContext && !photo && author ? productDesignations(author) : undefined;
  // Отдельно защищаем совпадения, которые нельзя снять даже для проверенного товара.
  const protectedTerms = designation ? new Set<string>() : undefined;
  const forbidden = new Set<string>();
  // Только родовые признаки из проверенного ответа самого бота. Совпадение
  // с иным источником по-прежнему блокирует запрос, URL проверяются целиком.
  const descriptionTerms = new Set<string>();
  const summaryUrlTerms = new Set<string>();
  const privateNumbers = new Set<string>();
  // Сегмент, встречавшийся только внутри публичной ссылки, можно сверить
  // при повторном чтении ровно этой карточки из квитанции показанной подборки.
  const linkOnly = new Map<string, string>();
  const protect = (text: string, strict: boolean, current = false) => {
    const tokens = words(text);
    if (!tokens.length) return;
    const width = strict ? 1 : Math.min(current ? 6 : 4, tokens.length);
    if (protectedTerms && !strict) {
      for (const [quote] of text.matchAll(/«[^»]+»|“[^”]+”|„[^“]+“|"[^"]+"|^>.+$/gmu)) {
        const parts = words(quote);
        for (const pair of segments(parts, Math.min(2, parts.length))) protectedTerms.add(pair);
      }
    }
    const linked = new Map<string, string>();
    if (!strict && text.includes('https://')) {
      const other = text.replace(/https:\/\/[^\s<>"«»]+/gu, (raw) => {
        const card = productLink(raw.replace(/[.,;!?)\]]+$/u, ''));
        if (!card) return raw;
        for (const key of segments(words(card.url), width)) linked.set(key, card.url);
        return ' ';
      });
      if (linked.size) for (const key of segments(words(other), width)) linked.delete(key);
    }
    for (const key of segments(tokens, width)) {
      if (!strict && photo?.publicFeature(text, key)) {
        descriptionTerms.add(key);
        continue;
      }
      if (!strict && width === 1 && key.length < 2) continue;
      if (strict) protectedTerms?.add(key);
      const url = linked.get(key);
      if (url && (!forbidden.has(key) || linkOnly.get(key) === url)) linkOnly.set(key, url);
      else linkOnly.delete(key);
      forbidden.add(key);
    }
  };
  function protectPhrase(tokens: string[], width: number, always = false) {
    if (!tokens.length) return;
    for (const key of segments(tokens, Math.min(width, tokens.length))) {
      if (always) protectedTerms?.add(key);
      forbidden.add(key);
      linkOnly.delete(key);
    }
  }
  function summaries(value: unknown) {
    if (!Array.isArray(value)) return collect(value, true);
    for (const row of value) {
      if (!row || typeof row !== 'object' || typeof row.text !== 'string') {
        collect(row, true);
        continue;
      }
      const { text, from, to, level, timezone, ...extra } = row;
      collect(extra, true);
      // Даты границ периода не описывают людей. Для URL оставляем прежнюю
      // проверку каждого слова, включая служебные поля.
      for (const field of [from, to, level, timezone]) {
        if (typeof field === 'string') {
          for (const term of words(field)) summaryUrlTerms.add(term);
        } else collect(field, true);
      }
      const tokens = words(text);
      for (const term of tokens) {
        summaryUrlTerms.add(term);
        if (/\p{N}/u.test(term) && !/^(?:19|20)\d{2}$/u.test(term)) protectPhrase([term], 1);
      }
      // Для цитаты достаточно пары соседних слов. Короткую цитату или
      // сводку защищаем целиком, включая название из одного слова.
      protectPhrase(tokens, 3);
      const normalized = text.normalize('NFKC');
      for (const [quote] of normalized.matchAll(/«[^»]+»|“[^”]+”|„[^“]+“|"[^"]+"/gu))
        protectPhrase(words(quote), 2, true);
      for (const [part] of normalized.matchAll(
        /[\p{L}\p{N}_.+-]{0,64}@[\p{L}\p{N}_.-]+|https?:\/\/\S+|\+?\d[\d ()-]{5,24}\d/giu,
      )) {
        protect(part, true);
        if (/^\+?\d/u.test(part)) protect(part.replace(/\D/gu, ''), true);
      }
    }
  }
  function collect(value: unknown, strict: boolean, own = false): void {
    // Документ из одного числа тоже разбирается как JSON. Закрытое число
    // нельзя разрешить повторно в составе обозначения товара.
    if (strict && typeof value === 'number') {
      privateNumbers.add(String(value));
      protectedTerms?.add(String(value));
      return;
    }
    if (typeof value === 'string') {
      protect(value, strict, own);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collect(item, strict);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, part] of Object.entries(value)) {
      if (['kind', 'time', 'role', 'ref', 'type', 'status'].includes(key)) continue;
      if (!strict && key === 'chatSummaries') {
        summaries(part);
        continue;
      }
      const secret = strict || sensitiveFields.test(key);
      collect(part, secret, key === 'current' || (own && key === 'text' && !secret));
    }
  }
  function observe(text: string, strict = false) {
    if (!protectContext) return;
    try {
      const data = JSON.parse(text);
      collect(data, strict);
    } catch {
      protect(text, strict);
    }
  }
  const permitted = (text: string, previousCard?: string, product = false, query = false) => {
    if (!protectContext) return true;
    if (identifying.test(text)) return false;
    const terms = words(text);
    const span = product ? designation?.(text) : undefined;
    const start = span ? words(span.before).length : 0;
    const end = span ? start + words(span.value).length : 0;
    // «256GB» и «256 ГБ» должны учитывать одну и ту же защиту чисел и цитат.
    if (span && protectedTerms) {
      const parts = words(span.value.replace(/(\d)(?:gb|гб)/gu, '$1'));
      if ([1, 2].some((n) => segments(parts, n).some((s) => protectedTerms.has(s)))) return false;
    }
    return ![1, 2, 3, 4, 5, 6].some((size) =>
      segments(terms, size).some((s, index) => {
        if (!query && descriptionTerms.has(s)) return true;
        if (!forbidden.has(s) || (previousCard && linkOnly.get(s) === previousCard)) return false;
        return index < start || index + size > end || protectedTerms?.has(s);
      }),
    );
  };
  const url = (raw: string, previousCard?: string, discoveredOzon?: string) => {
    const u = publicUrl(raw);
    if (
      !u ||
      /(?:^|\.)(?:vk\.com|vk\.ru|vk\.cc|userapi\.com|t\.me|vkuseraudio\.net|vkuserphoto\.ru|vkuser\.net)$/iu.test(
        u.hostname,
      )
    )
      return false;
    if (
      [...u.searchParams.keys()].some((k) =>
        /(?:token|secret|auth|signature|password|access_key|session|^sid$|^key$|^sig$)/iu.test(k),
      )
    )
      return false;
    try {
      const path = decodeURIComponent(u.pathname);
      if (
        /(?:^|\/)(?:login|auth|private|account|token|invite|oauth|reset|session)(?:$|\/)/iu.test(
          path,
        )
      )
        return false;
      if (hasPathSecret(path) || [...u.searchParams.values()].some(hasSearchSecret)) return false;
      if (discoveredOzon) {
        const values = ozonVariables(discoveredOzon, u);
        return (
          !!values &&
          permitted(values.join(' ')) &&
          values.every((v) => !summaryUrlTerms.has(v) && !privateNumbers.has(v))
        );
      }
      const exact =
        previousCard && productLink(raw)?.url === previousCard ? previousCard : undefined;
      const host = domainToUnicode(u.hostname);
      const resource = path + decodeURIComponent(u.search.replaceAll('+', ' '));
      return (
        permitted(host) &&
        permitted(resource, exact) &&
        ![...words(host), ...words(resource)].some((term) => summaryUrlTerms.has(term))
      );
    } catch {
      return false;
    }
  };
  function observeEnrichment(text: string) {
    if (!protectContext) return;
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      for (const key of ['participantCards', 'chatPassport']) collect(data[key], true);
      summaries(data.chatSummaries);
    } catch {
      protect(text, true);
    }
  }
  return {
    observe,
    observeEnrichment,
    allows: (text: string, product = false) =>
      !hasSearchSecret(text) &&
      (!protectContext || !hasSearchContact(text)) &&
      permitted(text, undefined, product, true),
    url,
    ...(photo && { photo }),
  };
}
export type RequestPrivacy = ReturnType<typeof requestPrivacy>;
