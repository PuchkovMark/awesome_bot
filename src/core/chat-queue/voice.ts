import { randomUUID } from 'node:crypto';
import type { ConnectionScope } from '../../contracts/index';
import type { PersonaReplies } from '../../contracts/persona-reply';
import type { VersionRef } from '../../contracts/versioning';
import type { VoiceMessagePort, VoicePublication } from '../../contracts/voice-message';
import {
  maxSpeechTextLength,
  synthesisModel,
  synthesisReserve,
  type SpeechClient,
  type SpeechUsage,
} from '../../speech/openai';
import { speechStore } from '../../storage/speech-store';
import { personaWordings } from '../../storage/persona-wordings';
import { traceBackend } from '../../storage/trace-store';
import type { ContextRecord } from '../../storage/context-types';
import type { Storage } from '../../storage/types';
import type { AgentLoopSummary } from '../agent-loop/types';
import { createAttemptSummary } from '../agent-loop/summary';
import { sayWords } from '../message-router/voice-intent';
import type { QueueCompletion, QueueHandlerInput, QueueOutcome } from './types';

export const voiceSourceUnavailable = 'Не удалось прочитать выбранное сообщение.';

// Номер задания привязан к чату и поколению. Сохраняем только ссылку на
// версию, чтобы при восстановлении проверить уже подготовленную запись.
const voiceVersion = (ref: VersionRef | null) =>
  JSON.stringify(ref ? [ref.area, ref.key, ref.version] : null);

// Пометка распознавателя обозначает потерю части исходной записи.
const partialSpeech = (recording: string) => /\[неразборчиво\]/iu.test(recording);

type VoiceStatus = 'current' | 'question_unavailable' | 'source_unavailable';

export interface PreparedVoiceAccess {
  readonly publication: VoicePublication;
  readonly status: () => VoiceStatus;
  verify(signal: AbortSignal, isCurrent: () => boolean): Promise<VoiceStatus>;
  confirm(messageId: string): void;
}

export type VoiceReply =
  | { kind: 'draft'; current: () => boolean }
  | { kind: 'transcript'; sourceId: number; receipt: string; text: string; current: () => boolean };

export interface VoiceQuestion {
  readonly reply?: VoiceReply;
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
  readonly personaReplies: PersonaReplies;
  readonly storage: Storage;
  readonly speech?: SpeechClient;
  readonly port: VoiceMessagePort;
  readonly disclosed: (scope: ConnectionScope, version: number | undefined) => boolean;
}) {
  const store = speechStore(options.storage);
  const personas = personaWordings(options.storage);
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
    const disclosed = () => options.disclosed(scope, work.disclosureVersion);
    async function wording(
      kind: 'voiceClarify' | 'action',
      text: string,
      allowed: () => boolean,
      summary?: AgentLoopSummary,
    ): Promise<QueueCompletion> {
      const current = () => !work.signal.aborted && work.isCurrent() && disclosed() && allowed();
      if (!current()) return { outcome: 'interrupted' };
      const resume = work.pauseForModel?.();
      try {
        const reply = await options.personaReplies({
          kind,
          scope,
          chatId: scope.chatId,
          text,
          current,
          signal: work.signal,
          key: 'voice:' + work.jobId + ':' + kind,
        });
        if (!reply || reply.chatId !== scope.chatId || !current() || !reply.current())
          return { outcome: 'interrupted' };
        return {
          ...complete(reply.text, summary),
          authored: {
            text: reply.text,
            version: reply.version,
            ...(reply.origin === 'technical' && { technical: true }),
          },
        };
      } finally {
        resume?.();
      }
    }
    if (!route.voiceCommand && !recording && question.replyToMessageId) {
      const source = await messages.reply(scope, question.replyToMessageId, question.id, 16384);
      if (!work.isCurrent()) return { outcome: 'interrupted' };
      const voice = source && store.recording(scope, source.id);
      if (source && voice) {
        const sourceIds = [question.id, source.id];
        const current = () =>
          disclosed() &&
          store.currentSources(scope, sourceIds) &&
          store.recording(scope, source.id)?.text === voice.text;
        const check = async (signal: AbortSignal) => {
          if (signal.aborted || !current()) return false;
          const selected = {
            ...source,
            text: voice.caption ?? source.text,
            recordings: voice.rows,
          };
          const state = await options.port.check(scope.chatId, question, selected, {
            signal,
            isCurrent: current,
          });
          return state === 'current' && !signal.aborted && current();
        };
        const available = await check(work.signal);
        if (!work.isCurrent()) return { outcome: 'interrupted' };
        if (!available) return complete(voiceSourceUnavailable);
        if (!voice.text) return wording('voiceClarify', 'Нет расшифровки', current);
        // Цитата доступна для дословного чтения или ответа по смыслу. Вызовы записи закрыты.
        const partial = partialSpeech(voice.text);
        return {
          transcript: question.text,
          reply: {
            kind: 'transcript',
            sourceId: source.id,
            receipt: source.messageId,
            text: voice.text,
            current,
          },
          async finish(completion) {
            if (typeof completion === 'string') return completion;
            if (
              partial &&
              completion.result?.kind === 'complete' &&
              !completion.actionAnswer &&
              !completion.authored?.technical
            )
              completion = await wording(
                'voiceClarify',
                'Неразборчивый фрагмент',
                current,
                completion.result.summary,
              );
            return {
              ...completion,
              toolSourceIds: [...new Set([...sourceIds, ...(completion.toolSourceIds ?? [])])],
              toolResultsCurrent: () => current() && (completion.toolResultsCurrent?.() ?? true),
              verifyToolSources: async (signal) =>
                (await check(signal)) && ((await completion.verifyToolSources?.(signal)) ?? true),
            };
          },
        };
      }
    }
    if (!route.voiceCommand && !recording) {
      if (!options.speech || !disclosed() || question.forwardedIds?.length) return null;
      return {
        reply: {
          kind: 'draft',
          current: () => disclosed() && store.currentSources(scope, [question.id]),
        },
        finish: async (completion) => completion,
      };
    }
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
    if (!disclosed())
      return complete('Голосовые функции будут доступны после уведомления об обработке записей.');
    const questionSource = recording
      ? { ...question, text: recording.caption ?? question.text, recordings: recording.rows }
      : question;
    const selectedVoice = selected && store.recording(scope, selected.id);
    const selectedSource =
      selected && selectedVoice
        ? {
            ...selected,
            text: selectedVoice.caption ?? selected.text,
            recordings: selectedVoice.rows,
          }
        : selected;
    const configuredSpeech = options.speech;
    const questionText = recording?.text
      ? recording.caption === null
        ? recording.text
        : question.text
      : undefined;
    const uncertain = recording?.text && partialSpeech(recording.text);
    if (!configuredSpeech) {
      if (!recording) return complete('Голосовые функции сейчас недоступны.');
      const ids = [question.id];
      const current = () =>
        disclosed() &&
        store.currentSources(scope, ids) &&
        store.recording(scope, question.id)?.text === recording.text;
      const check = async (signal: AbortSignal) =>
        !signal.aborted &&
        current() &&
        (await options.port.check(scope.chatId, questionSource, undefined, {
          signal,
          isCurrent: current,
        })) === 'current' &&
        !signal.aborted &&
        current();
      if (!(await check(work.signal)) || !work.isCurrent()) return { outcome: 'interrupted' };
      if (!questionText || uncertain)
        return wording(
          'voiceClarify',
          uncertain ? 'Неразборчивый фрагмент' : 'Нет расшифровки',
          current,
        );
      return {
        transcript: questionText,
        finish: async (result) => {
          if (typeof result === 'string') return result;
          return {
            ...result,
            toolSourceIds: [...new Set([...ids, ...(result.toolSourceIds ?? [])])],
            toolResultsCurrent: () => current() && (result.toolResultsCurrent?.() ?? true),
            verifyToolSources: async (signal) =>
              (await check(signal)) && ((await result.verifyToolSources?.(signal)) ?? true),
          };
        },
      };
    }
    const speech = configuredSpeech;
    const job = store.start(scope, work.jobId);
    if (!job || job.confirmed || (job.attemptedAt !== null && job.attachment === null))
      return { outcome: 'interrupted' };
    const saved = job;
    let expectedVersion = saved.wordingVersion;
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
        if (
          words === undefined &&
          saved.attemptedAt === null &&
          ((saved.text !== null && expectedVersion === null) ||
            (expectedVersion !== null &&
              expectedVersion !== voiceVersion(personas.persona(scope)?.ref ?? null)))
        )
          return 'question_unavailable';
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
      lastStatus = await options.port.check(
        scope.chatId,
        questionSource,
        selectedSource ?? undefined,
        {
          signal,
          isCurrent: () => current() && status() === 'current',
        },
      );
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
      if (completion.result?.kind !== 'complete' || completion.authored?.technical)
        return completion;
      let source = completion.result.text;
      // /скажи передаёт дословный материал участника. При восстановлении
      // используем готовую запись и проверяем её версию, без второго вызова.
      if (words === undefined && saved.text === null) {
        if (completion.authored?.text !== source) {
          const result = await wording(
            'action',
            source,
            () => status() === 'current',
            completion.result.summary,
          );
          if (!result.authored || result.authored.technical) return result;
          source = result.authored.text;
          completion = { ...completion, ...result };
        }
        if (!completion.authored) return { outcome: 'interrupted' };
        expectedVersion = voiceVersion(completion.authored.version);
      }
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
          expectedVersion,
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
    if (recording) {
      const checked = await verify(work.signal, isCurrent);
      if (checked !== 'current') return unavailable(checked);
      if (!questionText || uncertain)
        return speak(
          await wording(
            'voiceClarify',
            uncertain ? 'Неразборчивый фрагмент' : 'Нет расшифровки',
            () => status() === 'current',
          ),
        );
    }
    return {
      ...(questionText !== undefined && { transcript: questionText }),
      finish: (completion) =>
        typeof completion === 'string' ? Promise.resolve(completion) : speak(completion),
    };
  };
}
