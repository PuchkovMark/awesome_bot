import {
  fitDiagnostics,
  knownOperation,
  operations,
  type AttemptDetails,
  type CallDetails,
  type DelegationDetails,
  type ReplyDiagnostics,
} from '../../contracts/reply-diagnostics';
import type { LlmClient, LlmRequest, LlmToolDescription } from '../../llm/types';

const nonnegative = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
type Receipt = Pick<CallDetails, 'committed' | 'repeatBlocked' | 'confirmation'>;
type Result = { text: string; outcome: CallDetails['outcome']; sourceIds?: readonly number[] };

function memoryState(request: LlmRequest): AttemptDetails['memory'] {
  for (const m of request.messages) {
    if (m.role !== 'user') continue;
    try {
      const data = JSON.parse(m.text);
      if (data?.kind !== 'untrusted_chat_data') continue;
      const card = !!data.conversationTopics?.length;
      if (data.topicEvidence?.statements?.length)
        return data.topicEvidence.incomplete
          ? card
            ? 'partial_card'
            : 'partial'
          : card
            ? 'checked_card'
            : 'checked';
      if (card) return 'card';
    } catch {
      /* Обычное текстовое сообщение. */
    }
  }
  return;
}
function outputForm(text: string): NonNullable<CallDetails['returnedAs']> {
  try {
    const value = JSON.parse(text);
    if (typeof value === 'number' || typeof value?.result === 'number') return 'number';
    if (Array.isArray(value) && !value.length) return 'empty';
  } catch {
    /* Неизмеримый результат. */
  }
  return 'untracked';
}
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

export function replyObserver(
  waitMs: number,
  assessmentMs: number | null,
  scope: 'group' | 'delegation' = 'group',
  previous?: ReplyDiagnostics,
) {
  // В личке наблюдаем только доступ и вызов помощника. Не разбираем историю, запросы и результаты.
  const privateTurn = scope === 'delegation';
  const mask = (names: readonly string[]) =>
    operations(privateTurn ? names.filter((name) => name === 'delegate') : names);
  const masks = (schemas: readonly LlmToolDescription[]) => mask(schemas.map((t) => t.name));
  const start = performance.now();
  const attempts: AttemptDetails[] = [...(previous?.attempts ?? [])];
  const calls: CallDetails[] = [...(previous?.calls ?? [])];
  const delegation = new Map<number, DelegationDetails>();
  previous?.delegation?.forEach((detail, i) => delegation.set(i + 1, detail));
  const completedSteps = attempts.at(-1)?.step ?? 0;
  let available = 0,
    opened = 0,
    ordinal = calls.at(-1)?.ordinal ?? 0,
    attempt = Math.max(attempts.at(-1)?.attempt ?? 0, calls.at(-1)?.attempt ?? 0),
    step = completedSteps + 1,
    parent: number | null = null;
  let phase: AttemptDetails['phase'] = 'ordinary',
    modelMs = previous?.modelMs ?? 0,
    preparationMs: number | null = previous?.preparationMs ?? null;
  const repeated = new Map<string, number>();
  const seen = new Set<string>();
  let recent: { index: number; refs: string[] }[] = [];
  let dropped = previous?.dropped ?? 0,
    restricted = 0,
    noRoom = 0;
  // Живут только в пределах обращения. Снимок хранит равенство, без ключей поиска.
  const queries = new Map<string, Set<string>>();
  const observed = new Set<number>();

  function input(request: LlmRequest) {
    const retained = new Set<string>();
    let measurable = !privateTurn;
    for (const message of privateTurn ? [] : request.messages) {
      if (message.role === 'assistant' || !message.text) continue;
      const refs = references(message.text, seen);
      if (refs) for (const ref of refs) retained.add(ref);
      else if (message.role === 'tool') measurable = false;
    }
    const issued = masks(request.tools ?? []);
    const memory = privateTurn ? undefined : memoryState(request);
    attempts.push({
      attempt: ++attempt,
      step,
      available: available | issued,
      ...(memory && { memory }),
      ...(restricted && { restricted }),
      ...((noRoom & ~issued) !== 0 && { noRoom: noRoom & ~issued }),
      issued,
      opened,
      phase,
      retained: measurable ? retained.size : null,
    });
    noRoom = 0;
    restricted = 0;
    if (attempts.length > 32) {
      attempts.shift();
      dropped++;
    }
  }

  function call(
    name: string,
    result: Result,
    index: number,
    outer: number | null,
    args?: string,
    receipt?: Receipt,
  ) {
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
    let sameInput: boolean | undefined, newSources: number | undefined;
    if (page) {
      if (args !== undefined && args.length <= 4096) {
        const values = queries.get(key) ?? new Set<string>();
        try {
          const obj = JSON.parse(args);
          const query = JSON.stringify(obj, (_key, value: unknown) =>
            value && typeof value === 'object' && !Array.isArray(value)
              ? Object.fromEntries(
                  Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
                )
              : value,
          );
          sameInput = values.has(query);
          if (values.size < 64) {
            values.add(query);
            queries.set(key, values);
          } else if (!sameInput) sameInput = undefined;
        } catch {
          /* Не сохраняем некорректные условия. */
        }
      }
      if (result.sourceIds && observed.size + result.sourceIds.length <= 4096) {
        const count = observed.size;
        for (const id of result.sourceIds) observed.add(id);
        newSources = observed.size - count;
      } else if (!page.shown && page.shown !== null) newSources = 0;
    }
    calls.push({
      ...(sameInput !== undefined && { sameInput }),
      ...(newSources !== undefined && { newSources }),
      ...(result.outcome === 'success' && receipt),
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
    previousChecks(mask: number) {
      // В записи сохранён порядок выдачи номеров. При неполной записи сопоставлять по позиции нельзя.
      const checks = previous?.delegation;
      if (!checks?.length || (mask !== 1 && mask !== 3) || checks.length !== (mask === 3 ? 2 : 1))
        return;
      return checks.map(({ state }, index) => ({ branch: index + 1, status: state }));
    },
    delegation(branch: number, details: DelegationDetails) {
      if (branch === 1 || branch === 2) delegation.set(branch, details);
    },
    consulted(branch: number) {
      const detail = delegation.get(branch);
      if (detail) delegation.set(branch, { ...detail, consulted: true });
    },
    client(client: LlmClient): LlmClient {
      return {
        ...(client.inputMeter && { inputMeter: client.inputMeter }),
        ...(client.runSteps && { runSteps: client.runSteps }),
        ...(client.confirmsDispatch && { confirmsDispatch: true }),
        async complete(request) {
          const begin = performance.now();
          preparationMs ??= Math.round(begin - start);
          const index = attempt + 1;
          try {
            input(request);
          } catch {
            dropped++;
          }
          // Очередь может сохранить итог синхронно при отмене, ещё до finally клиента.
          let measured = false;
          let trace: AttemptDetails['trace'];
          let inputTokens: number | null = null;
          let cachedInputTokens: number | null = null;
          let outputTokens: number | null = null;
          let reasoningTokens: number | null = null;
          const measure = () => {
            if (measured) return;
            measured = true;
            const durationMs = Math.max(0, Math.round(performance.now() - begin));
            modelMs += durationMs;
            const i = attempts.findIndex((item) => item.attempt === index);
            if (i >= 0)
              attempts[i] = {
                ...attempts[i]!,
                durationMs,
                ...(trace && { trace }),
                ...(inputTokens !== null && { inputTokens }),
                ...(cachedInputTokens !== null &&
                  inputTokens !== null &&
                  cachedInputTokens <= inputTokens && { cachedInputTokens }),
                ...(outputTokens !== null && { outputTokens }),
                ...(reasoningTokens !== null &&
                  outputTokens !== null &&
                  reasoningTokens <= outputTokens && { reasoningTokens }),
              };
          };
          request.signal?.addEventListener('abort', measure, { once: true });
          try {
            const result = await client.complete(request);
            trace = result?.trace;
            if (result?.kind !== 'error') {
              inputTokens = nonnegative(result?.usage?.input);
              cachedInputTokens = nonnegative(result?.usage?.cachedInputTokens);
              outputTokens = nonnegative(result?.usage?.output);
              reasoningTokens = nonnegative(result?.usage?.reasoningTokens);
            }
            return result;
          } finally {
            request.signal?.removeEventListener('abort', measure);
            measure();
          }
        },
      };
    },
    excluded(names: readonly string[], why: 'restricted' | 'noRoom') {
      if (why === 'restricted') restricted |= mask(names);
      else noRoom |= mask(names);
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
      step = completedSteps + steps + 1;
    },
    begin(name: string) {
      const index = ++ordinal;
      if (name === 'run_code') {
        parent = index;
        recent = [];
      }
      return index;
    },
    nested(name: string, result: Result, args?: string) {
      if (privateTurn) return;
      call(name, result, ++ordinal, parent, args);
    },
    end(index: number, name: string, result: Result, args?: string, receipt?: Receipt) {
      if (privateTurn && name !== 'delegate') return;
      if (name === 'run_code' && result.outcome === 'success') {
        const returned = references(result.text, seen);
        for (const { index, refs } of recent) {
          const i = calls.findIndex((c) => c.ordinal === index);
          if (i < 0) continue;
          const matched = refs.filter((ref) => returned?.has(ref)).length;
          calls[i] = {
            ...calls[i]!,
            returned: returned && refs.length ? matched : null,
            returnedAs: matched
              ? 'references'
              : calls[i]!.shown === 0
                ? 'empty'
                : outputForm(result.text),
          };
        }
      }
      call(name, result, index, null, args, receipt);
      if (name === 'run_code') parent = null;
    },
    finish(topic: boolean): ReplyDiagnostics {
      return fitDiagnostics({
        version: 1,
        ...(delegation.size && {
          delegation: [...delegation].sort(([a], [b]) => a - b).map(([, result]) => result),
        }),
        waitMs: previous?.waitMs ?? waitMs,
        assessmentMs: previous ? previous.assessmentMs : assessmentMs,
        modelMs,
        preparationMs,
        dropped,
        attempts,
        calls,
        parts: 0,
        topic: topic && !privateTurn ? 'pending' : 'none',
      });
    },
  };
}
export type ReplyObserver = ReturnType<typeof replyObserver>;
