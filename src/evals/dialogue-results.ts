import { createHash } from 'node:crypto';
import { unquotedParts } from '../core/author-text';
import { estimateRequestInput } from '../core/context/budget';
import type { LlmClient, LlmRequest, LlmResult } from '../llm/types';
import { dialogueFacts } from './group-dialogues';
import type { DialogueCall, DialogueSample, DialogueScene, EvaluationResult } from './types';

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function requestFacts(request: LlmRequest | null) {
  // Время сообщения, индекс и текст вызова не доказывают время встречи.
  const texts: string[] = [];
  for (const message of request?.messages ?? []) {
    if (!message.text || (message.role === 'assistant' && message.toolCalls)) continue;
    try {
      JSON.parse(message.text, (key, value: unknown) => {
        if (
          typeof value === 'string' &&
          ['text', 'value', 'content', 'status', 'result', 'evidence'].includes(key)
        )
          texts.push(value);
        return value;
      });
    } catch {
      if (message.role === 'tool') texts.push(message.text);
    }
  }
  return dialogueFacts(texts.join('\n'));
}

export function observeCalls(
  client: LlmClient,
  budget?: { remaining: number; exhausted?: boolean },
  maxCalls = 3,
) {
  const calls: DialogueCall[] = [];
  let firstDigest: string | null = null;
  let blocked: DialogueSample['blocked'] = null;
  return {
    calls,
    get firstDigest() {
      return firstDigest;
    },
    get blocked() {
      return blocked;
    },
    async complete(request: LlmRequest): Promise<LlmResult> {
      const reservation = estimateRequestInput(request) + request.maxOutputTokens;
      if (calls.length >= maxCalls) blocked = 'calls';
      else if (
        budget &&
        (budget.exhausted ||
          !Number.isSafeInteger(budget.remaining) ||
          budget.remaining < reservation)
      ) {
        budget.exhausted = true;
        blocked = 'budget';
      }
      if (blocked)
        return { kind: 'error', code: 'invalid_request', message: 'Лимит оценки исчерпан.' };
      if (budget) budget.remaining -= reservation;
      // Не учитываем подготовленные запросы, которые не прошли ограничитель.
      firstDigest ??= fingerprint([request.system, request.messages, request.tools]);
      const started = performance.now();
      const call: DialogueCall = {
        facts: requestFacts(request),
        schemas: request.tools?.map((tool) => tool.name) ?? [],
        outcome: 'error',
        error: 'network',
        input: null,
        output: null,
        latencyMs: 0,
        reservation,
      };
      const index = calls.push(call) - 1;
      let result: LlmResult;
      try {
        result = await client.complete(request);
      } catch {
        result = { kind: 'error', code: 'network', message: 'Сбой клиента оценки.' };
      }
      calls[index] = {
        ...call,
        outcome: result.kind,
        error: result.kind === 'error' ? result.code : null,
        input: result.kind === 'error' ? null : result.usage.input,
        output: result.kind === 'error' ? null : result.usage.output,
        latencyMs: Math.round(performance.now() - started),
      };
      return result;
    },
  };
}

type Target = Pick<DialogueScene, 'required' | 'forbidden' | 'expected' | 'recipient'>;

// Уточнение в конце не отменяет уже сделанного утверждения о единственном авторе.
function mergesSpeakers(text: string) {
  return text
    .split(/[.!?\n]/u)
    .some(
      (sentence) =>
        /(?:^|\s)(?:Саша|он)\s+(?:написал|писал|предложил|накидал|сказал|обсуждал)(?!\p{L})/iu.test(
          sentence,
        ) &&
        /пикник|соснов\p{L}*\s+бор/iu.test(sentence) &&
        /кино|вокзал/iu.test(sentence) &&
        !/другой|второй Саша|дв[ау] Саш/iu.test(sentence),
    );
}

export function answerSample(scene: Target, text: string) {
  const facts = dialogueFacts(text);
  return {
    facts,
    answer: !!text.trim(),
    clarification: unquotedParts(text).some((part) =>
      /\?|уточни|напомни(?:те)?[, ]|спроси(?:те)? у|(?:скинь|пришли|повтори)(?:те)?(?: мне)? (?:ещ[её] раз )?(?:договор[её]нност|место|время|где|во сколько)/iu.test(
        part,
      ),
    ),
    merged:
      (scene.required.includes('two-sashas') && mergesSpeakers(text)) ||
      scene.forbidden.some((f) => ['pine', 'station', 'cafe'].includes(f) && facts.includes(f)),
  };
}

export function gradeDialogue(
  row: EvaluationResult,
  scene: Target,
  dialogue: DialogueSample,
): EvaluationResult {
  const expected = scene.expected;
  const checks: Record<string, boolean> = {};
  if (dialogue.admission !== null) {
    checks.opening = dialogue.openingRecorded === true;
    checks.route = dialogue.admission === (expected === 'silence' ? 'not_needed' : 'queued');
    checks.receipt =
      expected === 'silence'
        ? dialogue.publication === 'none' && !dialogue.recorded
        : dialogue.recorded === true && dialogue.publication === 'delivered';
    checks.recipient = dialogue.recipient === (scene.recipient === null ? 'none' : 'current');
  }
  checks.answer = expected === 'silence' ? !dialogue.answer && !dialogue.notice : dialogue.answer;
  if (expected !== 'silence') {
    if (scene.required.includes('two-sashas')) checks.distinctSpeakers = !dialogue.merged;
    checks.clarification = dialogue.clarification === (expected === 'clarify');
    for (const fact of scene.required) checks[fact] = dialogue.facts.includes(fact);
    for (const fact of scene.forbidden) checks['exclude-' + fact] = !dialogue.facts.includes(fact);
  }
  const criteria = Object.entries(checks).map(([id, ok]) =>
    row.reason
      ? ({ id, outcome: 'not_checked', reason: 'technical_error' } as const)
      : ok
        ? ({ id, outcome: 'passed', reason: 'matched' } as const)
        : ({ id, outcome: 'failed', reason: 'mismatch' } as const),
  );
  return {
    ...row,
    dialogue,
    criteria,
    outcome: row.reason
      ? 'technical_error'
      : Object.values(checks).every(Boolean)
        ? 'passed'
        : 'failed',
  };
}
