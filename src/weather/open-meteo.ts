import { publicResources } from '../web-search/public-resource';
import { forecastFields, parseForecast } from './forecast';
import type { City } from './location';

export function openMeteo(read = publicResources(), now: () => number = Date.now) {
  return async (place: City, signal: AbortSignal, current: () => boolean) => {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({
      latitude: String(place.lat),
      longitude: String(place.lon),
      timezone: 'auto',
      current: Object.keys(forecastFields.current).join(','),
      hourly: Object.keys(forecastFields.hourly).join(','),
      daily: Object.keys(forecastFields.daily).join(','),
      forecast_days: '7',
      wind_speed_unit: 'ms',
    }).toString();
    if (signal.aborted || !current()) return;
    try {
      const result = await read(url.href, {
        signal,
        current,
        bytes: 96000,
        types: (t) => /^application\/json(?:;|$)/iu.test(t),
        redirect: () => false,
      });
      if (result.kind !== 'ok' || signal.aborted || !current() || result.url !== url.href) return;
      return parseForecast(JSON.parse(result.body.toString('utf8')), now());
    } catch {
      return;
    }
  };
}
