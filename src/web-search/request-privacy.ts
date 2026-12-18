import type { PhotoProductGate } from './photo-product-query';
import { domainToUnicode } from 'node:url';
import { publicUrl } from './public-resource';
import { productLink } from './products';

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
export function requestPrivacy(photo?: PhotoProductGate) {
  const forbidden = new Set<string>();
  const summaryUrlTerms = new Set<string>();
  // Сегмент, встречавшийся только внутри публичной ссылки, можно сверить
  // при повторном чтении ровно этой карточки из квитанции показанной подборки.
  const linkOnly = new Map<string, string>();
  const protect = (text: string, strict: boolean, current = false) => {
    const tokens = words(text);
    if (!tokens.length) return;
    const width = strict ? 1 : Math.min(current ? 6 : 4, tokens.length);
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
      if (!strict && width === 1 && key.length < 2) continue;
      const url = linked.get(key);
      if (url && (!forbidden.has(key) || linkOnly.get(key) === url)) linkOnly.set(key, url);
      else linkOnly.delete(key);
      forbidden.add(key);
    }
  };
  function protectPhrase(tokens: string[], width: number) {
    if (!tokens.length) return;
    for (const key of segments(tokens, Math.min(width, tokens.length))) {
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
        if (/\p{N}/u.test(term) && !/^(?:19|20)\d{2}$/u.test(term)) protect(term, true);
      }
      // Для цитаты достаточно пары соседних слов. Короткую цитату или
      // сводку защищаем целиком, включая название из одного слова.
      protectPhrase(tokens, 3);
      const normalized = text.normalize('NFKC');
      for (const [quote] of normalized.matchAll(/«[^»]+»|“[^”]+”|„[^“]+“|"[^"]+"/gu))
        protectPhrase(words(quote), 2);
      for (const [part] of normalized.matchAll(
        /[\p{L}\p{N}_.+-]{0,64}@[\p{L}\p{N}_.-]+|https?:\/\/\S+|\+?\d[\d ()-]{5,24}\d/giu,
      )) {
        protect(part, true);
        if (/^\+?\d/u.test(part)) protect(part.replace(/\D/gu, ''), true);
      }
    }
  }
  function collect(value: unknown, strict: boolean, own = false): void {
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
    try {
      const data = JSON.parse(text);
      collect(data, strict);
    } catch {
      protect(text, strict);
    }
  }
  const permitted = (text: string, previousCard?: string) => {
    if (identifying.test(text)) return false;
    const terms = words(text);
    return ![1, 2, 3, 4, 5, 6].some((size) =>
      segments(terms, size).some(
        (s) => forbidden.has(s) && (!previousCard || linkOnly.get(s) !== previousCard),
      ),
    );
  };
  const url = (raw: string, previousCard?: string) => {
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
    allows: (text: string) => permitted(text),
    url,
    ...(photo && { photo }),
  };
}
export type RequestPrivacy = ReturnType<typeof requestPrivacy>;
