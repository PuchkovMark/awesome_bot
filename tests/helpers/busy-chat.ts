import { summarizeDurations } from './queue-load-fixture';
export const profiles = ['rare', 'burst', 'flood'] as const;
export type Profile = (typeof profiles)[number];
export function schedule(profile: Profile) {
  const questions = profile === 'flood' ? 6 : 4;
  const result: { kind: 'question' | 'background' | 'candidate'; index: number; author: number }[] =
    [];
  const background = (index: number) =>
    result.push({
      kind: index % 4 === 3 ? 'candidate' : 'background',
      index,
      author: 100 + ((index + 10) % 120),
    });
  for (let n = 0; n < questions; n++) {
    result.push({ kind: 'question', index: n, author: 100 + n });
    if (profile === 'rare') for (let i = 0; i < 3; i++) background(n * 3 + i);
  }
  if (profile !== 'rare') for (let i = 0; i < 12; i++) background(i);
  return result;
}
export interface Observation {
  id: number;
  chat: number;
  at: number;
  admitted?: number;
  write?: number;
  row?: number;
  status?: string;
  started?: number;
  model?: number;
  search?: number;
  finished?: number;
  intervening?: number;
  sends: { at: number; answer: boolean }[];
}
export function outcome(row: Observation, end: number) {
  const first = row.sends.find((s) => s.answer) ?? row.sends[0];
  const result = first?.answer ? 'answer' : first ? 'notice' : 'silent';
  return {
    ...row,
    result,
    duplicates: Math.max(0, row.sends.length - 1),
    until: (first?.at ?? end) - row.at,
    queue:
      row.started === undefined || row.admitted === undefined
        ? undefined
        : row.started - row.admitted,
    preparation:
      row.model === undefined || row.started === undefined ? undefined : row.model - row.started,
    modelMs:
      row.finished === undefined || row.model === undefined
        ? undefined
        : row.finished - row.model - (row.search ?? 0),
    delivery: first?.answer && row.finished !== undefined ? first.at - row.finished : undefined,
    response: first?.answer ? first.at - row.at : undefined,
  };
}
export function distribution(input: (number | undefined)[]) {
  const values = input.filter((x) => x !== undefined);
  return values.length
    ? { n: values.length, ...summarizeDurations(values) }
    : { n: 0, medianMs: null, p95Ms: null };
}
export function totals(results: ReturnType<typeof outcome>[]) {
  const count = (kind: string) => results.filter((r) => r.result === kind).length;
  const measures = [
    'write',
    'queue',
    'preparation',
    'search',
    'modelMs',
    'delivery',
    'response',
    'intervening',
  ] as const;
  return {
    questions: results.length,
    answers: count('answer'),
    notices: count('notice'),
    silent: count('silent'),
    duplicates: results.reduce((n, r) => n + r.duplicates, 0),
    durations: Object.fromEntries(
      measures.map((key) => [key, distribution(results.map((r) => r[key]))]),
    ),
  };
}
