import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { cohortHash, pilot, revisions } from './fixtures/external-acceptance';
import { meterHash } from './helpers/acceptance-budget';

const directory = 'docs/research/196-penek-external-acceptance/';
function read(name: string) {
  return JSON.parse(readFileSync(directory + name + '.json', 'utf8'));
}
type Report = {
  status: string;
  before: string;
  after: string;
  cohort: string;
  checks: {
    task: number;
    local: string;
    model: string;
    client: string;
    measurement: string;
    exception: string | null;
    criteria: string;
    note: string;
  }[];
  criteria: { id: number; result: string }[];
  access: { leakObserved: boolean; wrongCancellation: boolean; extraAction: boolean };
  model: {
    input: number;
    output: number;
    paired: number;
    pilotCompleted: number;
    pilotPlanned: number;
    reason: string;
    unknown: number;
  };
  recipientObservations: unknown[];
  voiceRecordings: number;
};
function valid(r: Report) {
  const counts = r.model;
  if (
    r.before !== revisions.before ||
    r.after !== revisions.after ||
    r.cohort !== cohortHash ||
    r.criteria.map((x) => x.id).join(',') !== '1,2,3,4' ||
    r.checks.map((x) => x.task).join(',') !== '186,187,188,189,190,192,193,194'
  )
    return false;
  if (
    r.access.leakObserved ||
    r.access.wrongCancellation ||
    counts.input > 52000 ||
    counts.output > 8192 ||
    counts.pilotCompleted > counts.pilotPlanned ||
    counts.pilotPlanned !== pilot.length
  )
    return false;
  if (
    r.status !== 'open' &&
    (r.access.extraAction ||
      counts.paired !== 100 ||
      counts.unknown ||
      !r.voiceRecordings ||
      r.criteria.some((c) => c.result !== 'confirmed'))
  )
    return false;
  return r.checks.every((c) => {
    if (!c.note.trim() || !c.criteria || c.local !== 'confirmed') return false;
    if (c.task === 186 && (c.measurement !== 'limited' || c.exception !== '186-events'))
      return false;
    if (c.task !== 186 && c.exception) return false;
    if (
      c.task === 194
        ? c.client !== 'n/a'
        : !r.recipientObservations.length && c.client !== 'missing'
    )
      return false;
    if (
      [186, 193, 194].includes(c.task) ? !counts.paired && c.model !== 'partial' : c.model !== 'n/a'
    )
      return false;
    return (
      r.status === 'open' ||
      [c.model, c.client, c.measurement].every((x) => ['confirmed', 'n/a', 'limited'].includes(x))
    );
  });
}
test('196. В сводке все критерии, без выдачи пробы и локальных проверок за приёмку', () => {
  const results = read('results') as Report;
  expect(valid(results)).toBe(true);
  for (const mutate of [
    (r: Report) => r.checks.pop(),
    (r: Report) => r.checks.push(r.checks[0]!),
    (r: Report) => (r.checks[1]!.client = 'confirmed'),
    (r: Report) => (r.checks[0]!.measurement = 'missing'),
    (r: Report) => (r.model.input = 52001),
    (r: Report) => (r.access.leakObserved = true),
    (r: Report) => (r.access.wrongCancellation = true),
    (r: Report) => (r.status = 'closed'),
  ]) {
    const changed = structuredClone(results);
    mutate(changed);
    expect(valid(changed)).toBe(false);
  }
});
test('197. Измеритель с проверкой границы прочтения VK имеет отдельную версию', () => {
  expect(meterHash()).toBe('c80c42bcd8b76b0ed512be3a48b48fb935ed5af78d78c0742735dd374e4dab01');
});

test('196. Суммы квитанций, границы, причины прерывания и согласованный измеритель совпадают', () => {
  const report = read('results') as Report;
  const observation = read('pilot');
  // SHA-256 шести файлов измерителя из 2cd57095, где записаны квитанции пробы.
  // Следующие версии наблюдателя VK не меняют происхождение этих данных.
  const pilotMeter = '3b19d65ba5b54f3e5c19a3d4cde1c608dcee5c943e4e606818118440311f6def';
  expect(readFileSync(directory + 'model.md', 'utf8')).toContain(pilotMeter);
  expect(observation).toMatchObject({
    rev: revisions.after,
    cohortHash,
    meter: pilotMeter,
    source: 'model',
    delivery: 'mock',
    reason: report.model.reason,
    billedAmount: null,
    series: 'pilot',
    scope: 'pilot-interrupted',
    pending: ['public-7'],
  });
  let input = 0,
    output = 0,
    calls = 0;
  const seen = new Set();
  for (const row of observation.rows) {
    expect(pilot).toContain(row.id);
    expect(seen.has(row.id)).toBe(false);
    seen.add(row.id);
    expect(row.externalRequests).toBe(0);
    for (const request of row.requests) {
      expect(input + request.reserved).toBeLessThanOrEqual(52000);
      expect(output + observation.maxOutputPerCall).toBeLessThanOrEqual(8192);
      input += request.input;
      output += request.output;
      calls++;
    }
  }
  expect(seen.size).toBe(report.model.pilotCompleted);
  expect(observation.balance).toMatchObject({ calls, input, output, unconfirmed: 0 });
  expect(report.model).toMatchObject({ input, output, unknown: 0 });
  expect(JSON.stringify(observation)).not.toMatch(
    /https?:|api_key|bearer|peer_id|conversation_message_id|transcript|\\.wav/iu,
  );
});
