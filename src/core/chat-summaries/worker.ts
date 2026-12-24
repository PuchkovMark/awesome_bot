import { setTimeout as delay } from 'node:timers/promises';
import type { ConnectionScope } from '../../contracts/index';
import type {
  ChatSummaryStore,
  SummaryEntry,
  SummaryFact,
  SummaryLevel,
  SummaryPeriod,
} from '../../storage/chat-summary-store';
import { compressTexts, summarizeMessages, SummaryFailure, type Compression } from './compress';
import { localDay } from './calendar';
import { recapFormat, type AdaptiveRecap, type RecapNote } from './context';
import { incrementalRecap } from './incremental';

export interface SummaryRun {
  observe?(
    scope: ConnectionScope,
    selected: readonly number[],
    fresh: ReadonlyMap<number, number | null | undefined>,
    texts: ReadonlyMap<number, string>,
  ):
    | {
        instruction: string;
        example: readonly unknown[];
        invoke(
          request: Parameters<Compression['invoke']>[0],
          send: () => ReturnType<Compression['invoke']>,
        ): ReturnType<Compression['invoke']>;
        remembered: unknown[];
        current(): boolean;
        resolve(reply: string): import('../../storage/memory-evidence').MemoryChange[];
      }
    | undefined;
  readonly scope: ConnectionScope;
  readonly cutoff: number;
  readonly waitMs?: number;
  readonly thresholdTokens?: number;
  readonly jobId?: number;
  beforeCompute?(): void;
  readonly compression: Compression;
  readonly adaptive?: AdaptiveRecap;
  processPart?(
    scope: ConnectionScope,
    claim: { id: number; token: string },
    current: () => boolean,
    produce: () => Promise<RecapNote>,
  ): Promise<RecapNote>;
  current(): boolean;
  canStart?(): boolean;
  checkpoint?(
    summary: number,
    request: Parameters<Compression['invoke']>[0],
    current: () => boolean,
    send: () => ReturnType<Compression['invoke']>,
  ): ReturnType<Compression['invoke']>;
  beforeRaw?(): Promise<void>;
}
export interface SummaryPiece {
  entry: SummaryEntry;
  ids: readonly number[];
  facts?: readonly SummaryFact[];
}
type Work = SummaryRun & { readonly background?: true };
const backgroundRetryMs = 60 * 60_000;

export function summaryEngine(store: ChatSummaryStore, fragmentSize: number) {
  async function produce(
    run: Work,
    period: SummaryPeriod,
    level: SummaryLevel,
    ids: readonly number[],
    children: readonly SummaryPiece[],
  ) {
    const scope = run.scope;
    if (!run.current()) throw new SummaryFailure('cancelled');
    if (run.canStart && !run.canStart()) throw new SummaryFailure('busy');
    const acquire = () =>
      store.claim(
        scope,
        period,
        level,
        ids,
        children.map((child) => child.entry.id),
        Date.now(),
        run.background,
        run.jobId,
        run.adaptive ? { format: recapFormat, model: run.adaptive.model } : undefined,
      );
    run.beforeCompute?.();
    let claim = acquire();
    if (!claim && run.beforeRaw) {
      if (level === 'fragment' && store.inputsCurrent(scope, ids)) await run.beforeRaw();
      while (!claim && run.current() && !run.compression.signal.aborted) {
        if (
          !store.inputsCurrent(scope, ids) ||
          !store.current(
            scope,
            children.map((child) => child.entry.id),
          )
        )
          throw new SummaryFailure('cancelled');
        await delay(50, undefined, { signal: run.compression.signal });
        claim = acquire();
      }
    }
    if (!claim) throw new SummaryFailure('busy');
    if (claim.kind === 'deferred') throw new SummaryFailure('deferred');
    if (claim.kind === 'ready') return { entry: claim.entry, ids };
    const owned = claim;
    const current = () =>
      !run.compression.signal.aborted && run.current() && store.hold(scope, claim.id, claim.token);
    try {
      const compression: Compression = {
        ...run.compression,
        retainCompleteNotes: !!run.beforeRaw,
        invoke(request) {
          if (!current()) throw new SummaryFailure('cancelled');
          const send = () => run.compression.invoke(request, current, undefined, level);
          return run.checkpoint ? run.checkpoint(owned.id, request, current, send) : send();
        },
      };
      let summary: string;
      if (level === 'fragment') {
        await run.beforeRaw?.();
        if (!current()) throw new SummaryFailure('cancelled');
        const rows = store.messages(scope, ids);
        if (rows.length !== ids.length) throw new SummaryFailure('cancelled');
        summary = await summarizeMessages(rows, period.timezone, compression);
      } else {
        const notes = children.map((child) => child.entry.text).filter(Boolean);
        summary =
          notes.length > 1 ? await compressTexts(notes, compression, ids.length) : (notes[0] ?? '');
      }
      if (!current()) throw new SummaryFailure('cancelled');
      // День и неделя в этом режиме ссылаются на один уже собранный фрагмент.
      const facts = run.adaptive ? children[0]?.facts : undefined;
      const entry = store.finish(scope, claim.id, claim.token, summary, facts);
      if (!entry) throw new SummaryFailure('cancelled');
      return { entry, ids };
    } catch (error) {
      try {
        const retryAfter =
          error instanceof SummaryFailure && error.reason === 'output_exhausted'
            ? Date.now() + backgroundRetryMs
            : undefined;
        store.release(scope, claim.id, claim.token, retryAfter);
      } catch {
        /* Старое поколение уже закрыто. */
      }
      throw error;
    }
  }
  function ready(
    scope: ConnectionScope,
    period: SummaryPeriod,
    level: SummaryLevel,
    cutoff: number,
    ids: readonly number[],
    chronological = false,
  ): SummaryPiece | undefined {
    const expected = new Set(ids);
    const highest = ids.reduce((a, b) => Math.max(a, b), 0);
    const entry = store
      .entries(scope, period, level, cutoff)
      .find(
        (row) =>
          row.count === ids.length &&
          row.lastId === highest &&
          (chronological
            ? store.chronologicalCoverage(scope, row.id, ids)
            : store.sources(scope, row.id).every((id) => expected.has(id))),
      );
    // Все источники видимы и входят в тот же период и границу. Равенство мощностей означает полное покрытие.
    return entry ? { entry, ids } : undefined;
  }
  async function fragments(
    run: Work,
    period: SummaryPeriod,
    ids: readonly number[],
    closeTail: boolean,
    save?: (piece: SummaryPiece) => void,
  ) {
    const remaining = new Set(ids);
    const order = new Map(ids.map((id, index) => [id, index]));
    const pieces: SummaryPiece[] = [];
    for (const row of store.entries(run.scope, period, 'fragment', run.cutoff)) {
      const covered = store.sources(run.scope, row.id);
      if (!covered.length || !covered.every((id) => remaining.has(id))) continue;
      const positions = covered.map((id) => order.get(id)!);
      const first = positions.reduce((a, b) => Math.min(a, b));
      const last = positions.reduce((a, b) => Math.max(a, b));
      if (run.beforeRaw && last - first + 1 !== covered.length) continue;
      for (const id of covered) remaining.delete(id);
      const piece = { entry: row, ids: covered.sort((a, b) => order.get(a)! - order.get(b)!) };
      pieces.push(piece);
      save?.(piece);
    }
    const batchesOfIds: number[][] = [];
    let batch: number[] = [];
    function flush() {
      if (batch.length && (closeTail || batch.length === fragmentSize)) batchesOfIds.push(batch);
      batch = [];
    }
    for (const id of ids) {
      if (remaining.has(id)) {
        batch.push(id);
        if (batch.length === fragmentSize) flush();
      } else if (run.beforeRaw) flush();
    }
    flush();
    const width = run.beforeRaw ? 2 : 1;
    let postponed: SummaryFailure | undefined;
    for (let start = 0; start < batchesOfIds.length; start += width) {
      const batches = batchesOfIds.slice(start, start + width);
      const completed = await Promise.allSettled(
        batches.map((batch) => produce(run, period, 'fragment', batch, [])),
      );
      for (const result of completed)
        if (result.status === 'fulfilled') {
          pieces.push(result.value);
          save?.(result.value);
        }
      for (const result of completed) {
        if (result.status === 'fulfilled') continue;
        const error: unknown = result.reason;
        if (
          run.background &&
          error instanceof SummaryFailure &&
          (error.reason === 'output_exhausted' || error.reason === 'deferred')
        )
          postponed ??= error;
        else throw error;
      }
    }
    if (postponed) throw postponed;
    return pieces.sort((a, b) => order.get(a.ids[0]!)! - order.get(b.ids[0]!)!);
  }
  async function day(run: Work, period: SummaryPeriod, closed: boolean, now: number) {
    const ids = run.adaptive
      ? store.chronologicalIds(run.scope, period, run.cutoff)
      : store.ids(run.scope, period, run.cutoff);
    if (!ids.length) return;
    const cached = ready(run.scope, period, 'day', run.cutoff, ids, !!run.adaptive);
    if (cached && (!run.adaptive || cached.entry.text.trim())) return cached;
    if (run.adaptive) {
      const part = await incrementalRecap(store, run, period, ids, closed ? undefined : now);
      if (part && closed) return produce(run, period, 'day', ids, [part]);
      return;
    }
    const parts = await fragments(run, period, ids, closed);
    if (closed) return produce(run, period, 'day', ids, parts);
  }
  async function maintain(input: SummaryRun, first: number, now: number, timezone: string) {
    const run: Work = { ...input, background: true };
    const today = localDay(now, timezone);
    const week = { ...today, from: localDay(now, timezone, -7).from, to: today.from };
    const days: SummaryPiece[] = [];
    let weekComplete = true;
    for (
      let period = localDay(first, timezone);
      period.from <= today.from;
      period = localDay(period.to, timezone)
    ) {
      if (!run.current()) throw new SummaryFailure('cancelled');
      const inWeek = period.from >= week.from && period.to <= week.to;
      try {
        const { pending } = store.recoveryCoverage(run.scope, period, run.cutoff);
        if (inWeek && pending) weekComplete = false;
        const entry = await day(run, period, period.to <= today.from && !pending, now);
        if (entry && inWeek) days.push(entry);
      } catch (error) {
        if (
          !(error instanceof SummaryFailure) ||
          (error.reason !== 'output_exhausted' && error.reason !== 'deferred')
        )
          throw error;
        if (inWeek) weekComplete = false;
      }
      await delay(0, undefined, { signal: run.compression.signal });
    }
    if (weekComplete && days.length) {
      const ids = days.flatMap((piece) => piece.ids);
      if (run.adaptive) {
        if (!ready(run.scope, week, 'rolling', run.cutoff, ids, true)) {
          const part = await incrementalRecap(store, run, week, ids);
          if (part) await produce(run, week, 'rolling', ids, [part]);
        }
        return;
      }
      ids.sort((a, b) => a - b);
      if (!ready(run.scope, week, 'rolling', run.cutoff, ids))
        await produce(run, week, 'rolling', ids, days);
    }
  }
  return { maintain, ready, fragments, produce };
}
export type SummaryEngine = ReturnType<typeof summaryEngine>;
