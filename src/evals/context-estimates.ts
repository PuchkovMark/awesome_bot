import type { InputClass } from '../core/context/request-budget';

export type Measurement = {
  format: InputClass;
  split: 'tune' | 'control' | 'answer';
  model: string;
  version: string;
  old: number;
  local: number;
  actual: number | null;
  localMs: number;
};

function median(list: number[]) {
  const ordered = [...list].sort((a, b) => a - b);
  return ordered.length
    ? (ordered[Math.floor((ordered.length - 1) / 2)]! + ordered[Math.floor(ordered.length / 2)]!) /
        2
    : null;
}

function errors(values: number[]) {
  return {
    medianAbsolute: median(values.map((n) => Math.abs(n))),
    over: Math.max(0, ...values),
    under: Math.max(0, ...values.map((n) => -n)),
  };
}

// Отдельный вызов после получения позднего usage пересчитывает весь отчёт.
// Подбор никогда не видит расход контрольных примеров.
export function contextEstimates(samples: readonly Measurement[], model: string, version: string) {
  return (['plain', 'schemas', 'results'] as const).map((format) => {
    const rows = samples.filter((s) => s.format === format && s.split !== 'answer');
    const known = rows.filter(
      (s): s is Measurement & { actual: number } =>
        s.model === model &&
        s.version === version &&
        s.actual !== null &&
        Number.isSafeInteger(s.actual) &&
        s.actual > 0,
    );
    const tune = known.filter((s) => s.split === 'tune');
    const control = known.filter((s) => s.split === 'control');
    const training = errors(tune.map((s) => s.local - s.actual));
    const margin = 256 + Math.ceil(training.under / 32) * 32;
    const old = errors(control.map((s) => s.old - s.actual)),
      local = errors(control.map((s) => s.local - s.actual));
    const reserved = errors(control.map((s) => s.local + margin - s.actual));
    const missing = rows.length - known.length;
    const enabled =
      !missing &&
      tune.length === 4 &&
      control.length === 2 &&
      !reserved.under &&
      old.medianAbsolute !== null &&
      local.medianAbsolute !== null &&
      local.medianAbsolute < old.medianAbsolute;
    return {
      format,
      training,
      old,
      local,
      reserved,
      margin,
      enabled,
      missing,
      medianMs: median(rows.map((s) => s.localMs)),
    };
  });
}
