import { purposes, waitReasons, workOutcomes, workStates } from './token-breakdown';
type Data = Record<string, unknown>;
const object = (value: unknown): value is Data =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const optional = (n: unknown) => n === null || count(n);
const decimal = (n: unknown) => typeof n === 'string' && /^\d{1,25}$/u.test(n);
const member = (n: unknown, list: readonly string[]) => typeof n === 'string' && list.includes(n);
const keys = (r: Data, fields: string[], valid: (n: unknown) => boolean) =>
  fields.every((k) => valid(r[k]));
const amounts = ['input', 'output', 'unknownInput', 'unknownOutput'] as const;
function rows(input: unknown): input is Record<(typeof amounts)[number], string>[] {
  if (!Array.isArray(input) || input.length > purposes.length) return false;
  const names = new Set();
  for (const row of input) {
    if (
      !object(row) ||
      !member(row.purpose, purposes) ||
      names.has(row.purpose) ||
      !keys(row, [...amounts, 'attempts', 'reasoning', 'withoutReasoning', 'repeats'], decimal)
    )
      return false;
    if (
      row.estimates !== undefined &&
      (!object(row.estimates) || !keys(row.estimates, ['history', 'tool', 'schema'], decimal))
    )
      return false;
    names.add(row.purpose);
  }
  return true;
}
export function validBreakdown(input: unknown, total: unknown) {
  if (input === undefined) return true;
  if (
    !object(input) ||
    !optional(input.startedAt) ||
    !rows(input.rows) ||
    !Array.isArray(input.work) ||
    input.work.length > workStates.length * workOutcomes.length
  )
    return false;
  const costs = input.rows;
  if (!object(total) || !object(total.tokens)) return false;
  const all = total.tokens;
  if (
    !amounts.every((key) => String(costs.reduce((n, row) => n + BigInt(row[key]), 0n)) === all[key])
  )
    return false;
  for (const item of input.work) {
    if (
      !object(item) ||
      !member(item.state, workStates) ||
      !member(item.outcome, workOutcomes) ||
      !keys(item, ['count', 'waiting', 'pause', 'assembly', 'upload', 'sends'], count) ||
      !keys(item, ['firstPlan', 'mode', 'total', 'delivery'], optional) ||
      !Array.isArray(item.stages) ||
      item.stages.length > 64
    )
      return false;
    for (const stage of item.stages)
      if (
        !object(stage) ||
        !count(stage.number) ||
        !optional(stage.ms) ||
        !count(stage.tool) ||
        !rows(stage.rows)
      )
        return false;
  }
  const s = input.summary;
  return (
    s === undefined ||
    (object(s) &&
      decimal(s.confirmed) &&
      decimal(s.reserved) &&
      count(s.hits) &&
      count(s.retries) &&
      object(s.ready) &&
      keys(s.ready, ['fragment', 'day', 'rolling'], count) &&
      optional(s.readyThrough) &&
      optional(s.pending) &&
      member(s.reason, waitReasons))
  );
}
