import { marketplaceDomains, providerJson, rows, string, type SearchProvider } from './types';

function images(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 12).flatMap((item: unknown) => {
    const row = rows([item])[0];
    const imageUrl = typeof item === 'string' ? item : string(row?.url);
    return imageUrl ? [{ imageUrl, caption: string(row?.description) }] : [];
  });
}

export function tavily(key: string, request = fetch): SearchProvider {
  return async ({ query, kind, marketplace, depth, includeAnswer }, signal) => {
    const suffix =
      kind === 'video'
        ? 'видео'
        : kind === 'audio'
          ? 'аудиозапись слушать'
          : kind === 'pdf'
            ? 'filetype:pdf'
            : '';
    const result = await providerJson(
      request,
      'https://api.tavily.com/search',
      { authorization: 'Bearer ' + key },
      {
        query: suffix ? query + ' ' + suffix : query,
        max_results: 8,
        search_depth: depth ?? 'basic',
        ...(kind === 'news' && { topic: 'news' }),
        ...(includeAnswer && { include_answer: true }),
        include_images: kind === 'image',
        ...(kind === 'image' && { include_image_descriptions: true }),
        ...(marketplace && { include_domains: [marketplaceDomains[marketplace]] }),
      },
      signal,
    );
    if (typeof result === 'string') return result;
    const candidates = rows(result.results).flatMap((row) => {
      const candidate = {
        url: string(row.url),
        title: string(row.title),
        excerpt: string(row.content),
        ...(kind === 'news' &&
          string(row.published_date) && { published: string(row.published_date) }),
        ...(includeAnswer && string(result.answer) && { providerAnswer: string(result.answer) }),
      };
      if (kind !== 'image') return [candidate];
      const pictures = images(row.images);
      if (!pictures.length) return [candidate];
      return pictures.map(({ imageUrl, caption }) => ({
        ...candidate,
        url: candidate.url || imageUrl,
        imageUrl,
        title: caption || candidate.title,
      }));
    });
    if (kind !== 'image') return candidates;
    return [
      ...candidates.filter((item) => 'imageUrl' in item),
      ...images(result.images).map(({ imageUrl, caption }) => ({
        url: imageUrl,
        imageUrl,
        title: caption,
        excerpt: '',
      })),
      ...candidates.filter((item) => !('imageUrl' in item)),
    ];
  };
}

/** Вызывается только после проверки исходного и конечного адресов чтением из Пенька. */
export function tavilyExtract(key: string, request = fetch) {
  return async (url: string, signal: AbortSignal) => {
    const data = await providerJson(
      request,
      'https://api.tavily.com/extract',
      { authorization: 'Bearer ' + key },
      { urls: [url], extract_depth: 'basic', format: 'text', include_images: false },
      signal,
    );
    if (typeof data === 'string') return { kind: data };
    const hit = rows(data.results).find((row) => row.url === url);
    if (!hit || rows(data.failed_results).length || !string(hit.raw_content).trim())
      return { kind: 'unavailable' as const };
    return { kind: 'ok' as const, text: string(hit.raw_content) };
  };
}

export interface ResearchResult {
  id: string;
  status: 'completed' | 'failed' | 'pending';
  sources: readonly { url: string; title: string }[];
  report: string;
  credits?: number;
}

/** Новое исследование и проверка состояния используют разные методы HTTP. */
export function tavilyResearch(
  key: string,
  limits: { bot: number; chat: number },
  request = fetch,
) {
  async function call(
    input: { query: string } | { id: string },
    signal: AbortSignal,
  ): Promise<ResearchResult | 'unavailable' | 'timeout' | 'quota'> {
    const create = 'query' in input;
    const result = await providerJson(
      request,
      'https://api.tavily.com/research' + (create ? '' : '/' + encodeURIComponent(input.id)),
      { authorization: 'Bearer ' + key },
      create ? { input: input.query, model: 'mini', stream: false } : undefined,
      signal,
    );
    if (typeof result === 'string') return result;
    const id = string(result.request_id);
    if (!/^[a-zA-Z0-9_-]{1,192}$/u.test(id) || (!create && id !== input.id)) return 'unavailable';
    const usage = result.usage;
    const credits =
      usage && typeof usage === 'object' && 'credits' in usage ? usage.credits : undefined;
    return {
      id,
      status:
        result.status === 'completed'
          ? 'completed'
          : result.status === 'failed'
            ? 'failed'
            : 'pending',
      sources: rows(result.sources).map((row) => ({
        url: string(row.url),
        title: string(row.title),
      })),
      report: string(result.content),
      ...(typeof credits === 'number' &&
        Number.isSafeInteger(credits) &&
        credits >= 0 && { credits }),
    };
  }
  return { limits, call };
}
