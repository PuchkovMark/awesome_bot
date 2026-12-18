import data from './cities.json' with { type: 'json' };

export type City = Readonly<(typeof data.cities)[number]>;

const key = (s: string) => s.trim().toLowerCase().replaceAll('ё', 'е');
const places = new Map<string, City[]>();
for (const row of data.cities) {
  const name = key(row.city);
  const entries = places.get(name) ?? [];
  entries.push(Object.freeze(row));
  places.set(name, entries);
}

// Только значение поля инструмента. В провайдер уходят координаты из этой записи.
export function resolveCity(city: unknown, region?: unknown) {
  if (typeof city !== 'string' || (region !== undefined && typeof region !== 'string'))
    return { status: 'invalid' } as const;
  const choices = places.get(key(city));
  if (!choices) return { status: 'unknown_city' } as const;
  const match =
    region !== undefined
      ? choices.find((place) => key(place.region) === key(region))
      : choices.length === 1
        ? choices[0]
        : undefined;
  return match
    ? ({ status: 'ok', place: match } as const)
    : ({ status: 'clarify_region', regions: choices.map((c) => c.region) } as const);
}
