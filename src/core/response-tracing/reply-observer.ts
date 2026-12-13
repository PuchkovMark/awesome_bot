import {
  fitDiagnostics,
  knownOperation,
  operations,
  type AttemptDetails,
  type CallDetails,
  type ReplyDiagnostics,
} from '../../contracts/reply-diagnostics';
import type { LlmClient, LlmRequest, LlmToolDescription } from '../../llm/types';

const masks = (schemas: readonly LlmToolDescription[]) => operations(schemas.map((t) => t.name));
const nonnegative = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
type Result = { text: string; outcome: CallDetails['outcome'] };
function readPage(result: Result) {
  if (result.outcome !== 'success') return;
  try {
    const data = JSON.parse(result.text);
    if (!Array.isArray(data?.messages)) return;
    const refs: string[] = [];
    for (const message of data.messages) {
      if (typeof message?.ref === 'string' && /^ref_[a-f0-9]{8,64}$/u.test(message.ref))
        refs.push(message.ref);
    }
    return { found: nonnegative(data.found), shown: nonnegative(data.shown), refs };
  } catch {
    return;
  }
}
function references(text: string, known: Set<string>) {
  const refs = new Set<string>();
  try {
    JSON.parse(text, (key, value: unknown) => {
      if (key === 'ref' && typeof value === 'string' && known.has(value)) refs.add(value);
      return value;
    });
  } catch {
    return null;
  }
  return refs;
}

export function replyObserver(waitMs: number, assessmentMs: number | null) {
  const start = performance.now();
  const attempts: AttemptDetails[] = [];
  const calls: CallDetails[] = [];
  let available = 0,
    opened = 0,
    ordinal = 0,
    attempt = 0,
    step = 1,
    parent: number | null = null;
  let phase: AttemptDetails['phase'] = 'ordinary',
    modelMs = 0,
    preparationMs: number | null = null;
  const repeated = new Map<string, number>();
  const seen = new Set<string>();
  let recent: { index: number; refs: string[] }[] = [];
  let dropped = 0;

  function input(request: LlmRequest) {
    const retained = new Set<string>();
    let measurable = true;
    for (const message of request.messages) {
      if (message.role === 'assistant' || !message.text) continue;
      const refs = references(message.text, seen);
      if (refs) for (const ref of refs) retained.add(ref);
      else if (message.role === 'tool') measurable = false;
    }
    const issued = masks(request.tools ?? []);
    attempts.push({
      attempt: ++attempt,
      step,
      available: available | issued,
      issued,
      opened,
      phase,
      retained: measurable ? retained.size : null,
    });
    if (attempts.length > 32) {
      attempts.shift();
      dropped++;
    }
  }

  function call(name: string, result: Result, index: number, outer: number | null) {
    const key = knownOperation(name);
    const page =
      key === 'history_search' || key === 'history_read' || key === 'history_period'
        ? readPage(result)
        : undefined;
    const repeat = repeated.get(key) ?? 0;
    repeated.set(key, repeat + 1);
    if (page) {
      for (const ref of page.refs) if (seen.size < 512) seen.add(ref);
      if (outer !== null) recent.push({ index, refs: page.refs });
    }
    calls.push({
      attempt,
      ordinal: index,
      parent: outer,
      name: key,
      outcome: result.outcome,
      found: page?.found ?? null,
      shown: page?.shown ?? null,
      returned: outer === null && page ? page.refs.length : null,
      repeat,
    });
    if (calls.length > 32) {
      calls.shift();
      dropped++;
    }
  }
  return {
    client(client: LlmClient): LlmClient {
      return {
        async complete(request) {
          const begin = performance.now();
          preparationMs ??= Math.round(begin - start);
          try {
            input(request);
          } catch {
            dropped++;
          }
          try {
            return await client.complete(request);
          } finally {
            modelMs += Math.round(performance.now() - begin);
          }
        },
      };
    },
    catalog(schemas: readonly LlmToolDescription[]) {
      available = masks(schemas);
    },
    open(schemas: readonly LlmToolDescription[]) {
      opened |= masks(schemas);
    },
    compact(recovery: boolean) {
      phase = recovery ? 'overflow' : 'finish';
    },
    batch(steps: number) {
      step = steps + 1;
    },
    begin(name: string) {
      const index = ++ordinal;
      if (name === 'run_code') {
        parent = index;
        recent = [];
      }
      return index;
    },
    nested(name: string, result: Result) {
      call(name, result, ++ordinal, parent);
    },
    end(index: number, name: string, result: Result) {
      if (name === 'run_code' && result.outcome === 'success') {
        const returned = references(result.text, seen);
        if (returned)
          for (const { index, refs } of recent) {
            const i = calls.findIndex((c) => c.ordinal === index);
            if (i >= 0 && refs.length)
              calls[i] = { ...calls[i]!, returned: refs.filter((ref) => returned.has(ref)).length };
          }
      }
      call(name, result, index, null);
      if (name === 'run_code') parent = null;
    },
    finish(topic: boolean): ReplyDiagnostics {
      return fitDiagnostics({
        version: 1,
        waitMs,
        assessmentMs,
        modelMs,
        preparationMs,
        dropped,
        attempts,
        calls,
        parts: 0,
        topic: topic ? 'pending' : 'none',
      });
    },
  };
}
export type ReplyObserver = ReturnType<typeof replyObserver>;
