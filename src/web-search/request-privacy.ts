import { domainToUnicode } from 'node:url';
import { publicUrl } from './public-resource';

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
export function requestPrivacy() {
  const forbidden = new Set<string>();
  const protect = (text: string, strict: boolean, current = false) => {
    const tokens = words(text);
    if (!tokens.length) return;
    const width = strict ? 1 : Math.min(current ? 6 : 4, tokens.length);
    for (const key of segments(tokens, width))
      if (strict || width > 1 || key.length >= 2) forbidden.add(key);
  };
  function collect(value: unknown, strict: boolean, own = false) {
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
      const secret = strict || sensitiveFields.test(key);
      collect(part, secret, key === 'current' || (own && key === 'text' && !secret));
    }
  }
  function observe(text: string, strict = false) {
    try {
      collect(JSON.parse(text), strict);
    } catch {
      protect(text, strict);
    }
  }
  const allows = (text: string) => {
    if (identifying.test(text)) return false;
    const terms = words(text);
    return ![1, 2, 3, 4, 5, 6].some((size) => segments(terms, size).some((s) => forbidden.has(s)));
  };
  const url = (raw: string) => {
    const u = publicUrl(raw);
    if (
      !u ||
      /(?:^|\.)(?:vk\.com|vk\.ru|vk\.cc|userapi\.com|t\.me|vkuseraudio\.net)$/iu.test(u.hostname)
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
      return (
        allows(domainToUnicode(u.hostname)) &&
        allows(path + decodeURIComponent(u.search.replaceAll('+', ' ')))
      );
    } catch {
      return false;
    }
  };
  function observeEnrichment(text: string) {
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      for (const key of ['participantCards', 'chatPassport', 'chatSummaries'])
        collect(data[key], true);
    } catch {
      protect(text, true);
    }
  }
  return { observe, observeEnrichment, allows, url };
}
export type RequestPrivacy = ReturnType<typeof requestPrivacy>;
