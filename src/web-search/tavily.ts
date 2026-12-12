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
