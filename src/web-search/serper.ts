import { marketplaceDomains, providerJson, rows, string, type SearchProvider } from './types';

export function serper(key: string, request = fetch): SearchProvider {
  return async ({ query, kind, marketplace }, signal) => {
    const route = kind === 'image' ? 'images' : kind === 'video' ? 'videos' : 'search';
    const filters = [
      kind === 'pdf' && 'filetype:pdf',
      kind === 'audio' && 'аудио запись слушать',
      marketplace && 'site:' + marketplaceDomains[marketplace],
    ].filter(Boolean);
    const result = await providerJson(
      request,
      'https://google.serper.dev/' + route,
      { 'x-api-key': key },
      { q: [query, ...filters].join(' '), gl: 'ru', hl: 'ru', num: 8 },
      signal,
    );
    if (typeof result === 'string') return result;
    return rows(result[route === 'search' ? 'organic' : route]).map((row) => ({
      url: string(row.link) || (route === 'images' ? string(row.imageUrl) : ''),
      title: string(row.title),
      excerpt: string(row.snippet),
      ...(route === 'images' && { imageUrl: string(row.imageUrl) }),
    }));
  };
}
