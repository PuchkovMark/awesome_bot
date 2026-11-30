/// <reference lib="esnext.temporal" />
import type { ChatSummaryStore, SummaryPeriod } from '../../storage/chat-summary-store';
import { localDay } from './calendar';
import type { SummaryEngine, SummaryPiece, SummaryRun } from './worker';
import { parseRecapPeriod } from './recap-period';
import { isRecapRequest } from './recap-intent';
import { SummaryFailure } from './compress';

export function recapPeriod(
  text: string,
  now: number,
  timezone: string,
): SummaryPeriod | 'clarify' | null {
  if (!isRecapRequest(text)) return null;
  const result = parseRecapPeriod(text, now, timezone);
  return result.kind === 'period' ? result.period : 'clarify';
}

export async function recap(
  engine: SummaryEngine,
  store: ChatSummaryStore,
  run: SummaryRun,
  period: SummaryPeriod,
) {
  const complete: SummaryPiece[] = [];
  const incomplete = store.recoveryCoverage(run.scope, period, run.cutoff).partial;
  let partial = false;
  try {
    // Пустые участки вне доступного журнала не требуют перебора календарных дней.
    const bounds = store.bounds(run.scope, run.cutoff);
    const all = store.chronologicalIds(run.scope, period, run.cutoff);
    const cached = engine.ready(run.scope, period, 'rolling', run.cutoff, all, true);
    if (cached) complete.push(cached);
    else if (bounds.first !== null && bounds.last !== null) {
      for (
        let day = localDay(Math.max(period.from, bounds.first), period.timezone);
        day.from < period.to && day.from <= bounds.last;
        day = localDay(day.to, period.timezone)
      ) {
        if (!run.current()) throw new SummaryFailure('cancelled');
        const slice = {
          ...day,
          from: Math.max(day.from, period.from),
          to: Math.min(day.to, period.to),
        };
        const ids = store.chronologicalIds(run.scope, slice, run.cutoff);
        if (!ids.length) continue;
        const ready = engine.ready(run.scope, slice, 'day', run.cutoff, ids, true);
        if (ready) {
          complete.push(ready);
          continue;
        }
        const parts: SummaryPiece[] = [];
        try {
          const ordered = await engine.fragments(run, day, ids, true, (part) => parts.push(part));
          const daily = await engine.produce(run, slice, 'day', ids, ordered);
          complete.push(daily);
        } catch (error) {
          const order = new Map(ids.map((id, i) => [id, i]));
          complete.push(...parts.sort((a, b) => order.get(a.ids[0]!)! - order.get(b.ids[0]!)!));
          throw error;
        }
      }
    }
    if (complete.length > 1) {
      const ids = complete.flatMap((p) => p.ids);
      const result = await engine.produce(run, period, 'rolling', ids, complete);
      complete.splice(0, complete.length, result);
    }
  } catch (error) {
    if (
      !(error instanceof SummaryFailure) ||
      error.reason !== 'limit' ||
      !complete.some((p) => p.entry.text)
    )
      throw error;
    partial = true;
  }
  const used = complete.filter((p) => p.entry.text);
  const body = used.map((p) => p.entry.text).join('\n');
  return {
    text: partial
      ? 'Удалось собрать только часть переписки. ' + body
      : body && (incomplete || store.recoveryCoverage(run.scope, period, run.cutoff).partial)
        ? 'Пересказ по доступной части переписки. ' + body
        : body || 'За этот период нет доступных содержательных сообщений.',
    entries: (partial ? used : complete).map((p) => p.entry.id),
    ids: (partial ? used : complete).flatMap((p) => p.ids),
  };
}
