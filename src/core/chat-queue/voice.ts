import { randomUUID } from 'node:crypto';
import type { ConnectionScope } from '../../contracts/index';
import type { VoiceMessagePort, VoicePublication } from '../../contracts/voice-message';
import {
  maxSpeechTextLength,
  recognitionModel,
  synthesisModel,
  synthesisReserve,
  type SpeechClient,
  type SpeechUsage,
} from '../../speech/openai';
import { speechStore } from '../../storage/speech-store';
import { traceBackend } from '../../storage/trace-store';
import type { ContextRecord } from '../../storage/context-types';
import type { Storage } from '../../storage/types';
import type { AgentLoopSummary } from '../agent-loop/types';
import { createAttemptSummary } from '../agent-loop/summary';
import { sayWords, wantsVoiceAnswer } from '../message-router/voice-intent';
import type { QueueCompletion, QueueHandlerInput, QueueOutcome } from './types';

const repeatQuestion = 'Не удалось разобрать речь. Повторите, пожалуйста, вопрос.';
export const voiceSourceUnavailable = 'Не удалось прочитать выбранное сообщение.';

type VoiceStatus = 'current' | 'question_unavailable' | 'source_unavailable';

export interface PreparedVoiceAccess {
  readonly publication: VoicePublication;
  readonly status: () => VoiceStatus;
  verify(signal: AbortSignal, isCurrent: () => boolean): Promise<VoiceStatus>;
  confirm(messageId: string): void;
}

export interface VoiceQuestion {
  readonly transcript?: string;
  finish(completion: QueueOutcome | QueueCompletion): Promise<QueueOutcome | QueueCompletion>;
}

function complete(text: string, summary = createAttemptSummary().snapshot(0)): QueueCompletion {
  return {
    outcome: 'completed',
    result: { kind: 'complete', text, summary },
  };
}

function budgetFailure(kind: 'quota_exhausted' | 'token_budget_exhausted'): QueueCompletion {
  return { outcome: 'failed', result: { kind, summary: createAttemptSummary().snapshot(0) } };
}

export function createVoiceWork(options: {
  readonly storage: Storage;
  readonly speech?: SpeechClient;
  readonly port: VoiceMessagePort;
  readonly disclosed: (scope: ConnectionScope, version: number | undefined) => boolean;
}) {
  const store = speechStore(options.storage);
  const traces = traceBackend(options.storage);
  const messages = options.storage.contextMessages;

  return async (work: QueueHandlerInput): Promise<QueueCompletion | VoiceQuestion | null> => {
    const route = work.route;
    if (!route || route.kind === 'initiative') return null;
    const scope = work.scope;
    const entry = await messages.get(scope, work.messageId);
    if (!work.isCurrent()) return { outcome: 'interrupted' };
    if (!entry) return route.voiceCommand ? { outcome: 'interrupted' } : null;
    const question = entry;
    const recording = store.recording(scope, question.id);
    if (!route.voiceCommand && !recording && !wantsVoiceAnswer(question.text)) return null;
    const words = route.voiceCommand ? sayWords(question.text) : undefined;
    if (words === '' && route.voiceCommand === 'unavailable_reply')
      return complete(voiceSourceUnavailable);
    let selected: ContextRecord | null = null;
    if (words === '' && question.replyToMessageId) {
      selected = await messages.reply(
        scope,
        question.replyToMessageId,
        question.id,
        maxSpeechTextLength,
      );
      if (!work.isCurrent()) return { outcome: 'interrupted' };
      if (!selected?.text.trim() || selected.id === question.id)
        return complete(voiceSourceUnavailable);
      if (selected.truncated)
        return complete('Выбранное сообщение слишком длинное для одного голосового.');
    }
    if (words === '' && !selected)
      return complete('Напишите /скажи и текст или отправьте /скажи в ответ на сообщение.');
    const configuredSpeech = options.speech;
    if (!configuredSpeech) return complete('Голосовые функции сейчас недоступны.');
    const speech = configuredSpeech;
    const disclosed = () => options.disclosed(scope, work.disclosureVersion);
    if (!disclosed())
      return complete('Голосовые функции будут доступны после уведомления об обработке записей.');
    const job = store.start(scope, work.jobId);
    if (!job || job.confirmed || (job.attemptedAt !== null && job.attachment === null))
      return { outcome: 'interrupted' };
    const saved = job;
    const previousIds = JSON.parse(saved.context) as number[];
    if (saved.text === null && previousIds.length > 0 && !store.currentSources(scope, previousIds))
      return { outcome: 'interrupted' };
    if (previousIds.length && saved.selectedId !== (selected?.id ?? null))
      return complete(voiceSourceUnavailable);
    let ids = previousIds.length ? previousIds : [question.id, ...(selected ? [selected.id] : [])];
    let lastStatus: VoiceStatus = 'current';
    const isCurrent = () => !work.signal.aborted && work.isCurrent();
    function status(): VoiceStatus {
      try {
        if (!disclosed() || !store.currentSources(scope, [question.id]))
          return 'question_unavailable';
        if (selected && !store.currentSources(scope, [selected.id])) return 'source_unavailable';
        if (!store.currentSources(scope, ids)) return 'question_unavailable';
        return lastStatus;
      } catch {
        return 'question_unavailable';
      }
    }
    async function verify(signal: AbortSignal, current: () => boolean): Promise<VoiceStatus> {
      const before = status();
      if (before !== 'current') return before;
      if (signal.aborted || !current()) return 'question_unavailable';
      lastStatus = await options.port.check(scope.chatId, question, selected ?? undefined, {
        signal,
        isCurrent: () => current() && status() === 'current',
      });
      return signal.aborted || !current() ? 'question_unavailable' : status();
    }
    function unavailable(reason: VoiceStatus): QueueCompletion {
      return reason === 'source_unavailable'
        ? complete(voiceSourceUnavailable)
        : { outcome: 'interrupted' };
    }

    async function attempt<T extends { readonly kind: string; readonly usage?: SpeechUsage }>(
      model: string,
      allowance: { input: number; output: number },
      invoke: () => Promise<T>,
    ): Promise<T | QueueCompletion> {
      if (status() !== 'current' || !isCurrent()) return unavailable(status());
      const key = 'speech:' + randomUUID();
      const permit = work.admitModelAttempt?.(() => isCurrent() && status() === 'current', [], {
        key,
        purpose: 'direct',
        ...allowance,
      });
      if (permit === 'quota_exhausted' || permit === 'token_budget_exhausted')
        return budgetFailure(permit);
      if (typeof permit !== 'object') return { outcome: 'interrupted' };
      try {
        store.recordAttempt(scope, key, model);
        permit.sent?.();
      } catch {
        permit.cancelBeforeSend?.();
        return { outcome: 'interrupted' };
      }
      try {
        const result = await invoke();
        if (result.usage) {
          permit.recordUsage(result.usage);
          store.account(scope, key, result.usage);
        }
        if (result.kind === 'failed') permit.failed?.();
        return result;
      } catch {
        permit.failed?.();
        return { outcome: 'failed' };
      }
    }

    async function speak(completion: QueueCompletion): Promise<QueueCompletion> {
      if (completion.result?.kind !== 'complete') return completion;
      const source = completion.result.text;
      if (source.length > maxSpeechTextLength)
        return complete('Текст слишком длинный для одного голосового сообщения.');
      const evidence = completion.toolResultsCurrent;
      if (
        evidence?.() === false ||
        completion.participantCards?.current() === false ||
        completion.passportCurrent?.() === false ||
        completion.recapSources?.current() === false
      )
        return { outcome: 'interrupted' };
      if (previousIds.length === 0) {
        ids = [
          ...new Set([
            ...ids,
            ...(completion.toolSourceIds ?? []),
            ...(completion.participantCards?.sourceIds ?? []),
            ...(completion.recapSources?.sourceIds ?? []),
            ...(traces.get(scope, work.jobId)?.payload.context?.messageIds ?? []),
          ]),
        ];
      }
      const checked = await verify(work.signal, isCurrent);
      if (checked !== 'current') return unavailable(checked);
      if (
        previousIds.length === 0 &&
        !store.saveMaterial(
          scope,
          work.jobId,
          words === undefined ? source : null,
          ids,
          selected?.id ?? null,
        )
      )
        return unavailable(status());
      if (!saved.attachment) {
        const audio = await attempt(synthesisModel, synthesisReserve(source), () =>
          speech.synthesize(source, work.signal),
        );
        if ('outcome' in audio) return audio;
        if (audio.kind === 'failed') return { outcome: 'failed' };
        if (!isCurrent() || status() !== 'current') return unavailable(status());
        const reference = await options.port.upload(scope.chatId, audio.wave, {
          signal: work.signal,
          isCurrent: () => isCurrent() && status() === 'current',
        });
        if (!isCurrent() || status() !== 'current') return unavailable(status());
        if (!reference || !store.saveAttachment(scope, work.jobId, reference))
          return { outcome: 'failed' };
      }
      const publication = store.publication(scope, work.jobId);
      if (!publication) return { outcome: 'interrupted' };
      return {
        ...completion,
        voiceAccess: {
          publication,
          status,
          verify,
          confirm: (messageId) => store.confirm(scope, work.jobId, messageId),
        },
        toolSourceIds: ids,
      };
    }

    if (saved.text !== null) {
      const summary: AgentLoopSummary | undefined =
        traces.get(scope, work.jobId)?.payload.summary ?? undefined;
      return speak(complete(saved.text, summary));
    }
    if (words !== undefined) return speak(complete(words || selected!.text));
    let transcript: string | undefined;
    if (recording) {
      const checked = await verify(work.signal, isCurrent);
      if (checked !== 'current') return unavailable(checked);
      transcript =
        recording.transcript.state === 'ready'
          ? recording.transcript.text
          : (recording.recognition ?? undefined);
      if (transcript === undefined) {
        const audio = await options.port.download(scope.chatId, question, recording, {
          signal: work.signal,
          isCurrent: () => isCurrent() && status() === 'current',
        });
        if (!isCurrent() || status() !== 'current') return unavailable(status());
        if (!audio) return { outcome: 'failed' };
        const verified = await verify(work.signal, isCurrent);
        if (verified !== 'current') return unavailable(verified);
        const recognized = await attempt(
          recognitionModel,
          { input: Math.ceil(audio.durationSeconds * 10), output: 0 },
          () => speech.transcribe(audio, work.signal),
        );
        if ('outcome' in recognized) return recognized;
        if (recognized.kind === 'failed') return { outcome: 'failed' };
        if (!isCurrent() || status() !== 'current') return unavailable(status());
        if (!store.saveRecognition(scope, question.id, recognized.text))
          return { outcome: 'interrupted' };
        transcript = recognized.text;
      }
      if (!transcript) return speak(complete(repeatQuestion));
    }
    return {
      ...(transcript !== undefined && { transcript }),
      finish: (completion) =>
        typeof completion === 'string' ? Promise.resolve(completion) : speak(completion),
    };
  };
}
