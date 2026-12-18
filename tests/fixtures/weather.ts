export const weatherNow = Date.parse('2026-12-17T13:34:00Z');
export const voronezh = {
  city: 'Воронеж',
  region: 'Воронежская область',
  lat: 51.6593,
  lon: 39.1969,
};
export function weatherData(local = '2026-12-17T16:30') {
  const start = Date.parse(local.slice(0, 10) + 'T00:00Z');
  const time = (n: number, hour: number, chars: number) =>
    Array.from({ length: n }, (_, i) =>
      new Date(start + i * hour * 3600000).toISOString().slice(0, chars),
    );
  const hours = (v: number) => Array<number | null>(168).fill(v);
  const days = (v: number) => Array<number | null>(7).fill(v);
  const units = {
    time: 'iso8601',
    temperature_2m: '°C',
    apparent_temperature: '°C',
    wind_speed_10m: 'm/s',
    precipitation: 'mm',
    weather_code: 'wmo code',
  };
  return {
    timezone: 'Europe/Moscow',
    current_units: { ...units, interval: 'seconds' },
    current: {
      time: local,
      interval: 900,
      temperature_2m: -9.5,
      apparent_temperature: -13.8,
      wind_speed_10m: 1.7,
      precipitation: 0,
      weather_code: 3,
    },
    hourly_units: { ...units, precipitation_probability: '%' },
    hourly: {
      time: time(168, 1, 16),
      temperature_2m: hours(-9),
      apparent_temperature: hours(-11),
      wind_speed_10m: hours(2),
      precipitation: hours(0),
      weather_code: hours(3),
      precipitation_probability: hours(30),
    },
    daily_units: {
      time: 'iso8601',
      weather_code: 'wmo code',
      temperature_2m_min: '°C',
      temperature_2m_max: '°C',
      precipitation_probability_max: '%',
    },
    daily: {
      time: time(7, 24, 10),
      weather_code: days(3),
      temperature_2m_min: days(-12),
      temperature_2m_max: days(-5),
      precipitation_probability_max: days(40),
    },
  };
}
