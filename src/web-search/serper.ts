import { marketplaceDomains, providerJson, rows, string, type SearchProvider } from './types';

export function serper(key: string, request = fetch): SearchProvider {
  return async ({ query, kind, marketplace, country = 'ru', language = 'ru' }, signal) => {
    const route =
      (
        { image: 'images', video: 'videos', news: 'news', places: 'places' } as Partial<
          Record<typeof kind, string>
        >
      )[kind] ?? 'search';
    const filters = [
      kind === 'pdf' && 'filetype:pdf',
      kind === 'audio' && 'аудио запись слушать',
      marketplace && 'site:' + marketplaceDomains[marketplace],
    ].filter(Boolean);
    const result = await providerJson(
      request,
      'https://google.serper.dev/' + route,
      { 'x-api-key': key },
      { q: [query, ...filters].join(' '), gl: country, hl: language, num: 8 },
      signal,
    );
    if (typeof result === 'string') return result;
    if (kind === 'places')
      return rows(result.places).flatMap((row) => {
        const title = string(row.title);
        const address = string(row.address);
        if (!title || !address) return [];
        const params = new URLSearchParams({ api: '1', query: title + ', ' + address });
        if (string(row.placeId)) params.set('query_place_id', string(row.placeId));
        return [
          {
            title,
            url: 'https://www.google.com/maps/search/?' + params,
            address,
            excerpt: address,
            ...(typeof row.latitude === 'number' &&
              Math.abs(row.latitude) <= 90 &&
              typeof row.longitude === 'number' &&
              Math.abs(row.longitude) <= 180 && {
                latitude: row.latitude,
                longitude: row.longitude,
              }),
          },
        ];
      });
    return rows(result[route === 'search' ? 'organic' : route]).map((row) => ({
      url: string(row.link) || (route === 'images' ? string(row.imageUrl) : ''),
      title: string(row.title),
      excerpt: string(row.snippet),
      ...(kind === 'news' && string(row.date) && { published: string(row.date) }),
      ...(route === 'images' && { imageUrl: string(row.imageUrl) }),
    }));
  };
}
