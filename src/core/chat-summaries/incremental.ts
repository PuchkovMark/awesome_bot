import { setTimeout as delay } from 'node:timers/promises';
import type {
  ChatSummaryStore,
  SummaryPeriod,
  RecapContinuation,
  SummaryMessage,
} from '../../storage/chat-summary-store';
import type { SummaryRun } from './worker';
import { SummaryFailure } from './compress';
import { IncompleteRecap } from './facts';
import {
  recapContext,
  recapFormat,
  type RecapItem,
  type RecapNote,
  type RecapContext,
} from './context';

const waitForOtherWork = Symbol('wait');
type Work = SummaryRun & { background?: true };

/** Формируем полную порцию по фактическому входу. При переполнении сначала
 * сохраняем независимые отрезки, затем собираем сводки без исходного текста. */
function nextBatch(
  ctx: RecapContext,
  items: readonly RecapItem[],
  remaining: number,
  continuation?: RecapContinuation & { id: number },
) {
  const partIndex = continuation
    ? items.findIndex((item) => 'row' in item && item.row.id === continuation.id)
    : -1;
  if (partIndex >= 0)
    return {
      start: partIndex,
      length: 1,
      split: true,
      ...ctx.prepare([items[partIndex]!], remaining),
    };
  const full = ctx.prepare(items, remaining);
  if (full.fits) return { start: 0, length: items.length, split: false, ...full };
  const firstRaw = items.findIndex((item) => 'row' in item);
  const start = Math.max(0, firstRaw);
  let end = start;
  while (end < items.length && 'row' in items[end]! === (firstRaw !== -1)) end++;
  let low = start,
    high = end;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.prepare(items.slice(start, mid), remaining).fits) low = mid;
    else high = mid - 1;
  }
  if (low === start && firstRaw >= 0)
    return { start, length: 1, split: true, ...ctx.prepare([items[start]!], remaining) };
  if (low === start || (firstRaw === -1 && low - start === 1))
    throw new SummaryFailure(
      remaining < full.status.input + full.status.reserve ? 'limit' : 'context_limit',
    );
  return {
    start,
    length: low - start,
    split: false,
    ...ctx.prepare(items.slice(start, low), remaining),
  };
}

/** Если не помещается даже одна запись, двигаемся по кодовым точкам.
 * До обработки последней части запись не считается готовым источником. */
function readSegment(
  ctx: RecapContext,
  row: SummaryMessage,
  chars: readonly string[],
  remaining: number,
  prior?: RecapContinuation,
) {
  const from = prior?.consumed ?? 0;
  const part = (end: number) => [{ row: { ...row, text: chars.slice(from, end).join('') } }];
  let low = from,
    high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.prepare(part(mid), remaining, false, prior).fits) low = mid;
    else high = mid - 1;
  }
  if (low === from) {
    const status = ctx.prepare(part(from + 1), remaining, false, prior).status;
    throw new SummaryFailure(remaining < status.input + status.reserve ? 'limit' : 'context_limit');
  }
  return { consumed: low, items: part(low) };
}

async function compactContext(
  store: ChatSummaryStore,
  run: Work,
  ctx: RecapContext,
  items: RecapItem[],
  batch: ReturnType<typeof nextBatch>,
  period: SummaryPeriod,
) {
  const { selected } = batch;
  const { scope, compression } = run;
  const profile = run.adaptive!;
  const range = store.interval(scope, selected);
  if (
    range.n !== selected.length ||
    range.first === null ||
    range.last === null ||
    range.first < period.from ||
    range.last >= period.to
  )
    throw new SummaryFailure('cancelled');
  const portion = { from: range.first, to: range.last + 1, timezone: period.timezone };
  run.beforeCompute?.();
  if (run.canStart && !run.canStart()) throw new SummaryFailure('busy');
  const claim = store.claim(
    scope,
    portion,
    'fragment',
    selected,
    [],
    Date.now(),
    !!run.background,
    run.jobId,
    { format: recapFormat, model: profile.model },
  );
  if (!claim) return waitForOtherWork;
  if (claim.kind === 'deferred') throw new SummaryFailure('deferred');
  if (claim.kind === 'ready') {
    const ready = store
      .coverage(scope, portion, run.cutoff, selected, recapFormat)
      .find((note) => note.ids.length === selected.length);
    if (!ready) throw new SummaryFailure('cancelled');
    run.adaptive?.reused?.();
    return ready;
  }
  const current = () =>
    run.current() && !compression.signal.aborted && store.hold(scope, claim.id, claim.token);
  const inputs = items.slice(batch.start, batch.start + batch.length);
  const keepAlive = setInterval(() => {
    try {
      if (!current()) clearInterval(keepAlive);
    } catch {
      clearInterval(keepAlive);
    }
  }, 30_000);
  keepAlive.unref();
  const produce = async (): Promise<RecapNote> => {
    if (!current()) throw new SummaryFailure('cancelled');
    // Между предыдущими порциями могли изменить исходник со старым id.
    const raw = inputs.flatMap((item) => ('row' in item ? [item.row] : []));
    const notes = inputs.flatMap((item) => ('row' in item ? [] : [item.entry.id]));
    if (
      !store.current(scope, notes) ||
      (raw.length &&
        JSON.stringify(ctx.readHistory(raw.map((row) => row.id))) !== JSON.stringify(raw))
    )
      throw new SummaryFailure('cancelled');
    const chars = batch.split ? Array.from(raw[0]!.text) : undefined;
    const saved = chars ? undefined : store.partialFacts(scope, claim.id, claim.token);
    let prior: RecapContinuation | undefined = chars
      ? store.continuation(scope, period, selected, recapFormat)
      : undefined;
    for (;;) {
      const segment = chars
        ? readSegment(ctx, raw[0]!, chars, profile.remaining(), prior)
        : undefined;
      const initial = segment
        ? ctx.prepare(segment.items, profile.remaining(), false, prior)
        : saved
          ? ctx.prepare(inputs, profile.remaining(), false, undefined, saved)
          : batch;
      let advanced = false;
      for (const retry of [false, true]) {
        if (!current()) throw new SummaryFailure('cancelled');
        const prepared = retry
          ? ctx.prepare(segment?.items ?? inputs, profile.remaining(), true, prior, saved)
          : initial;
        const { request } = prepared;
        if (!prepared.fits || !ctx.contextStatus(request).fits) throw new SummaryFailure('limit');
        if (retry && request.maxOutputTokens <= initial.request.maxOutputTokens)
          throw new SummaryFailure('output_exhausted');
        const allowed = () => current() && prepared.memoryCurrent();
        const invoke = () =>
          compression.invoke(request, allowed, {
            phase: batch.phase,
            level:
              period.to - period.from > 2 * 86400000
                ? 'rolling'
                : batch.phase === 'merge'
                  ? 'day'
                  : 'fragment',
            retry,
            sent() {
              if (!allowed() || !store.pending(scope, claim.id, claim.token, Date.now()))
                throw new SummaryFailure('cancelled');
              return () => {
                store.pending(scope, claim.id, claim.token, 0);
              };
            },
          });
        const send = () => (prepared.observe ? prepared.observe(request, invoke) : invoke());
        const result = run.checkpoint
          ? await run.checkpoint(claim.id, request, allowed, send)
          : await send();
        if (!allowed()) {
          // Отозванные основания не публикуем. При полученной квитанции
          // не оставляем часть навсегда в ожидании неизвестного исхода.
          if ('usage' in result) store.pending(scope, claim.id, claim.token, 0);
          throw new SummaryFailure('cancelled');
        }
        if (result.kind === 'complete' && result.text.trim()) {
          let draft;
          try {
            draft = prepared.resolve(result.text);
          } catch (error) {
            if (!chars && error instanceof IncompleteRecap) {
              const facts = [...(saved ?? []), ...error.verified];
              if (!store.savePartial(scope, claim.id, claim.token, facts))
                throw new SummaryFailure('cancelled');
            } else store.pending(scope, claim.id, claim.token, 0);
            throw error;
          }
          if (segment && chars && segment.consumed < chars.length) {
            prior = { consumed: segment.consumed, draft };
            if (!store.advance(scope, claim.id, claim.token, prior))
              throw new SummaryFailure('cancelled');
            advanced = true;
            break;
          }
          return ctx.saveCheckpoint(claim, selected, draft);
        }
        if (
          result.kind !== 'error' ||
          !['network', 'timeout', 'cancelled', 'invalid_response', 'response_too_large'].includes(
            result.code,
          )
        )
          store.pending(scope, claim.id, claim.token, 0);
        if (result.kind === 'error' && result.code === 'rate_limit')
          throw new SummaryFailure('rate_limit');
        if (
          result.kind === 'incomplete' ||
          (result.kind === 'empty' &&
            (result.finishReason === 'length' || result.usage.output === request.maxOutputTokens))
        ) {
          if (retry) throw new SummaryFailure('output_exhausted');
          continue;
        }
        throw new SummaryFailure('unavailable');
      }
      if (!advanced) throw new SummaryFailure('output_exhausted');
    }
  };
  try {
    return await (run.processPart ? run.processPart(scope, claim, current, produce) : produce());
  } catch (error) {
    try {
      const pause = error instanceof SummaryFailure && error.reason === 'output_exhausted';
      store.release(scope, claim.id, claim.token, pause ? Date.now() + 3_600_000 : undefined);
    } catch {
      /* Подключение к беседе уже закрыто. */
    }
    throw error;
  } finally {
    clearInterval(keepAlive);
  }
}

function singleNote(items: readonly RecapItem[]): RecapNote | undefined {
  const item = items[0];
  return items.length === 1 && item && 'entry' in item ? item : undefined;
}

export async function incrementalRecap(
  store: ChatSummaryStore,
  run: Work,
  period: SummaryPeriod,
  ids: readonly number[],
  waitUntilDue?: number,
  progress?: (notes: readonly RecapNote[]) => void,
) {
  if (!ids.length) return;
  const profile = run.adaptive!;
  const ctx = recapContext(store, run, period, ids);
  for (;;) {
    const summaries = ctx.readSummary();
    const exact = singleNote(summaries);
    if (exact && exact.ids.length === ids.length) {
      if (!run.background) profile.reused?.();
      return exact;
    }
    if (run.beforeRaw) await run.beforeRaw();
    ctx.current(ids);
    const items = ctx.selectSources(summaries);
    if (waitUntilDue !== undefined) {
      const fresh = items.filter((item) => 'row' in item);
      if (!fresh.length) return;
      const since = fresh[0]!.row.timestamp;
      if (waitUntilDue - since < (run.waitMs ?? 3_600_000)) {
        const packed = ctx.prepare(fresh);
        const empty = ctx.prepare([]);
        // Неподтверждённый на квитанциях счётчик годится для выбора момента запуска.
        // Допуск каждого запроса независимо проверяется строгим profile.measure.
        let tokens: number | undefined;
        if (profile.estimate) {
          try {
            const total = profile.estimate(packed.request);
            const base = profile.estimate(empty.request);
            if (
              total !== undefined &&
              base !== undefined &&
              Number.isSafeInteger(total) &&
              Number.isSafeInteger(base) &&
              total > base &&
              base > 0
            )
              tokens = total - base;
          } catch {
            /* Локальный словарь недоступен. */
          }
        }
        if (tokens === undefined) {
          if (packed.status.method === 'local' && empty.status.method === 'local')
            tokens = packed.status.input - empty.status.input;
          else {
            // Для контрольных русских реплик проекта около 4 байт на токен.
            tokens =
              (Buffer.byteLength(packed.request.messages[0]!.text!) -
                Buffer.byteLength(empty.request.messages[0]!.text!)) /
              4;
          }
        }
        if (tokens < (run.thresholdTokens ?? 10_000)) return;
      }
    }
    for (;;) {
      const ready = singleNote(items);
      if (ready) return ready;
      progress?.(items.filter((item): item is RecapNote => 'entry' in item));
      const pending = store.continuation(run.scope, period, ids, recapFormat);
      const batch = nextBatch(ctx, items, profile.remaining(), pending);
      const result = await compactContext(store, run, ctx, items, batch, period);
      if (result === waitForOtherWork) {
        break;
      }
      items.splice(batch.start, batch.length, result);
    }
    if (run.background) throw new SummaryFailure('busy');
    // Фон мог закончить ровно нужную часть или её подмножество.
    // Повторяем только выбор покрытия, уже обработанные строки не оплачиваем.
    if (!run.current() || run.compression.signal.aborted) throw new SummaryFailure('cancelled');
    await delay(50, undefined, { signal: run.compression.signal }).catch(() => {
      throw new SummaryFailure('cancelled');
    });
  }
}
