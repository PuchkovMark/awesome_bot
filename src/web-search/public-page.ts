import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { publicResources } from './public-resource';

type Node = DefaultTreeAdapterTypes.Node;
const ignored = new Set(['script', 'style', 'noscript', 'template', 'svg', 'nav', 'footer']);
const blocks = new Set([
  'title',
  'h1',
  'h2',
  'h3',
  'p',
  'li',
  'div',
  'td',
  'dd',
  'dt',
  'br',
  'article',
]);
export function cleanText(value: string, limit: number) {
  return value
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()
    .slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/u, '');
}

function extract(html: string) {
  const root = parse(html);
  const text: string[] = [];
  const meta = new Map<string, string>();
  let inlineImage: string | undefined;
  const stack: Node[] = [root];
  let audio = false;
  let video = false;
  while (stack.length) {
    const node = stack.pop()!;
    const tag = 'tagName' in node ? node.tagName : '';
    if (ignored.has(tag)) continue;
    if (node.nodeName === '#text' && 'value' in node) text.push(node.value);
    if (blocks.has(tag)) text.push('\n');
    if ('attrs' in node) {
      const attr = (name: string) => node.attrs.find((item) => item.name === name)?.value;
      if (tag === 'meta') {
        const key = attr('property') ?? attr('name') ?? attr('itemprop');
        const value = attr('content');
        if (key && value && !meta.has(key)) meta.set(key, cleanText(value, 2048));
      }
      if (tag === 'audio') audio = true;
      if (tag === 'img' && !inlineImage) inlineImage = attr('src');
      if (tag === 'video') video = true;
    }
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
        stack.push(node.childNodes[index]!);
      }
    }
  }
  return {
    text: text
      .join(' ')
      .split('\n')
      .map((line) => cleanText(line, 1800))
      .filter(Boolean)
      .join('\n'),
    title: cleanText(meta.get('og:title') ?? '', 160),
    publication: meta.get('article:published_time') ?? meta.get('datePublished'),
    modified: meta.get('article:modified_time') ?? meta.get('dateModified'),
    eventTime: meta.get('event:start_time') ?? meta.get('startDate'),
    newsLocation: meta.get('geo.placename') ?? meta.get('locationCreated'),
    credit: meta.get('image:credit') ?? meta.get('og:image:credit'),
    image: meta.get('og:image') || inlineImage,
    audio: audio || meta.has('og:audio') || meta.get('og:type')?.startsWith('music.') === true,
    video: video || meta.has('og:video') || meta.get('og:type')?.startsWith('video.') === true,
  };
}

export async function openPublicPage(
  read: ReturnType<typeof publicResources>,
  value: string,
  signal: AbortSignal,
  allowRedirect?: (url: URL) => boolean,
) {
  const result = await read(value, {
    signal,
    ...(allowRedirect && { redirect: allowRedirect }),
    bytes: 480_000,
    partial: true,
    types: (type) =>
      /^(?:(?:text\/(?:html|plain)|application\/(?:xhtml\+xml|pdf)|video\/[\w.+-]+|audio\/[\w.+-]+)(?:;|$))/iu.test(
        type,
      ),
  });
  if (result.kind !== 'ok') return result;
  const type = result.type.toLowerCase();
  let text = '';
  if (/^text\/|^application\/xhtml/iu.test(type)) {
    const charset = /charset=["']?([\w-]+)/iu.exec(type)?.[1] ?? 'utf-8';
    try {
      text = new TextDecoder(charset).decode(result.body);
    } catch {
      text = result.body.toString('utf8');
    }
  }
  if (
    allowRedirect &&
    /<input[^>]*type\s*=\s*["']?password|войдите.{0,40}(?:для просмотра|чтобы прочитать)|sign in to (?:read|continue)/iu.test(
      text,
    )
  )
    return { kind: 'denied' as const };
  const data = /^text\/plain/iu.test(type)
    ? {
        text: cleanText(text, 1800),
        title: '',
        publication: undefined,
        modified: undefined,
        eventTime: undefined,
        newsLocation: undefined,
        credit: undefined,
        image: undefined,
        audio: false,
        video: false,
      }
    : extract(text);
  return { kind: 'ok' as const, url: result.url, type, ...data };
}

export function pageExcerpt(text: string, query: string, limit = 820) {
  const words =
    query
      .toLowerCase()
      .match(/[\p{L}\p{N}]{4,}/gu)
      ?.slice(0, 16) ?? [];
  const lines = text.split('\n');
  const best =
    lines
      .map((line, index) => ({
        index,
        score: words.filter((word) => line.toLowerCase().includes(word)).length,
      }))
      .sort((left, right) => right.score - left.score)[0]?.index ?? 0;
  const preview = cleanText(lines.slice(Math.max(0, best - 1), best + 3).join(' '), limit);
  // Модель может назвать фразу за границей окна, в том числе внутри одного
  // длинного абзаца. Не возвращаем его начало второй раз.
  const phrase = query.trim().toLowerCase();
  if (!phrase || preview.toLowerCase().includes(phrase)) return preview;
  const at = text.toLowerCase().indexOf(phrase);
  if (at < 0) return preview;
  const start = Math.max(0, at - Math.floor(limit / 4));
  return cleanText(text.slice(start).replace(/^[\uDC00-\uDFFF]/u, ''), limit);
}
