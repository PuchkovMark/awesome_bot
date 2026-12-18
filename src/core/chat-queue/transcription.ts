import type { RecordingRow } from '../../storage/voice-decision';
import { setTimeout as delay } from 'node:timers/promises';
import type { ConnectionScope, IncomingMessage } from '../../contracts/index';
import {
  usableTranscript,
  type LocalRecognizer,
  type VoiceMessagePort,
  type VoiceSource,
} from '../../contracts/voice-message';
import type { MessageInput, ResponseMode, Storage } from '../../storage/types';
import { recordingTranscripts, type InputRecording } from '../../storage/recording-transcripts';
import { directlyAddressesName } from '../message-router/name-address';

function inputs(attachments: IncomingMessage['attachments']): InputRecording[] {
  return attachments.flatMap(({ voiceTranscript, voiceDurationSeconds, reference }, position) =>
    voiceTranscript
      ? [
          {
            position,
            transcript: voiceTranscript,
            ...(reference && { reference }),
            ...(voiceDurationSeconds && { durationSeconds: voiceDurationSeconds }),
          },
        ]
      : [],
  );
}
interface Job {
  scope: ConnectionScope;
  id: number;
  current: () => boolean;
  finish?: (rows: readonly RecordingRow[]) => Promise<void>;
}

export function createTranscription(options: {
  storage: Storage;
  port: VoiceMessagePort;
  signal: AbortSignal;
  recognizer?: LocalRecognizer;
  hasSynthesis: boolean;
  scopes: () => readonly ConnectionScope[];
  ready: () => boolean;
  pendingMs?: number;
}) {
  const store = recordingTranscripts(options.storage);
  const signal = options.signal;
  const scheduled = new Set<number>();
  const queue: Job[] = [];
  let wake: (() => void) | undefined;
  function enqueue(job: Job) {
    if (scheduled.has(job.id) || signal.aborted) return;
    scheduled.add(job.id);
    queue.push(job);
    wake?.();
  }
  async function recognize(job: Job, row: RecordingRow) {
    const { scope, id } = job;
    const position = row.position;
    const controller = new AbortController();
    const lifetime = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(145_000)]);
    const isCurrent = () => {
      try {
        return (
          !lifetime.aborted &&
          job.current() &&
          store.get(scope, id).some((r) => r.position === position && r.state === 'pending')
        );
      } catch {
        return false;
      }
    };
    const guard = { signal: lifetime, isCurrent };
    const watch = setInterval(() => {
      if (!isCurrent()) controller.abort();
    }, 250);
    try {
      if (!isCurrent()) return;
      const question = {
        messageId: row.messageId,
        userId: row.userId,
        timestamp: row.timestamp,
        text: row.caption ?? '',
      };
      const recording: InputRecording = {
        position,
        ...(row.reference && { reference: row.reference }),
        transcript: { state: 'absent' },
      };
      const inspect = async () => {
        const latest = await options.port.inspect(scope.chatId, question, recording, guard);
        if (!isCurrent()) return null;
        if (latest?.state === 'ready' && usableTranscript(latest.text)) {
          store.save(scope, id, position, { source: 'platform', text: latest.text });
          return null;
        }
        return latest;
      };
      const failed = (cpuMs?: number) => {
        if (isCurrent())
          store.save(scope, id, position, {
            source: 'failed',
            ...(cpuMs !== undefined && { cpuMs }),
          });
      };
      if (!row.reference) return failed();
      let transcript = await inspect();
      if (!isCurrent()) return;
      if (transcript?.state === 'pending') {
        const wait = (row.receivedAt ?? 0) + (options.pendingMs ?? 1200) - Date.now();
        if (wait > 0) {
          await delay(wait, undefined, { signal: lifetime });
          if (!isCurrent()) return;
          transcript = await inspect();
          if (!isCurrent()) return;
        }
      }
      if (!transcript || !options.recognizer) return failed();
      const audio = await options.port.download(scope.chatId, question, recording, guard);
      if (!isCurrent()) return;
      if (!audio) {
        await inspect();
        return failed();
      }
      const result = await options.recognizer.transcribe(audio, lifetime);
      if (!isCurrent()) return;
      const fresh = await inspect();
      if (!isCurrent()) return;
      if (!fresh || result.kind === 'failed' || !usableTranscript(result.text))
        return failed(result.cpuMs);
      store.save(scope, id, position, {
        source: 'local',
        text: result.text,
        durationSeconds: audio.durationSeconds,
        ...(result.cpuMs !== undefined && { cpuMs: result.cpuMs }),
      });
    } catch {
      if (!signal.aborted && job.current()) store.save(scope, id, position, { source: 'failed' });
    } finally {
      clearInterval(watch);
      controller.abort();
    }
  }
  async function process(job: Job) {
    const { scope, id } = job;
    if (!job.current() || signal.aborted) return;
    const rows = store.get(scope, id);
    if (!rows.length) {
      store.cancel(scope, id);
      return;
    }
    for (const row of rows) if (row.state === 'pending') await recognize(job, row);
    if (signal.aborted || !job.current()) return;
    const result = store.get(scope, id);
    if (result.length && !result.some((r) => r.state === 'pending')) await job.finish?.(result);
  }
  return {
    stage(
      scope: ConnectionScope,
      message: MessageInput,
      incoming: IncomingMessage,
      mode: ResponseMode,
      version: number,
      ordinary: boolean,
      current: () => boolean,
      admit: (message: IncomingMessage, id: number, assignment: ConnectionScope) => Promise<void>,
    ) {
      if (!current() || signal.aborted) return;
      const recordings = inputs(incoming.attachments);
      const previous =
        options.hasSynthesis &&
        ordinary &&
        mode !== 'silent' &&
        (!incoming.isGroupChat ||
          (!incoming.hasOtherAddress &&
            incoming.replyAddress !== 'other' &&
            incoming.replyAddress !== 'unknown' &&
            (incoming.isMentioned ||
              incoming.isReplyToBot ||
              (!incoming.hasForwarded && directlyAddressesName(incoming.text)))));

      const reply =
        ordinary &&
        mode !== 'silent' &&
        !incoming.isGroupChat &&
        incoming.userId === scope.chatId &&
        (incoming.replyToMessageId || incoming.unverifiedReplyToMessageId || incoming.replyAddress)
          ? !incoming.hasForwarded &&
            !incoming.hasOtherAddress &&
            incoming.replyAddress !== 'unknown' &&
            incoming.replyAuthorId
            ? { author: incoming.replyAuthorId }
            : {}
          : undefined;
      const staged = store.stage(scope, message, recordings, version, previous, reply);
      if (!staged || staged.status !== 'inserted') return staged;
      const id = staged.id;
      const assigned = store.assignment(scope, id);
      const finish = async (rows: readonly RecordingRow[]) => {
        if (!current() || signal.aborted) return;
        const attachments = incoming.attachments.map((item, position) => {
          const row = rows.find((item) => item.position === position);
          return row?.text
            ? { ...item, voiceTranscript: { state: 'ready' as const, text: row.text } }
            : item;
        });
        await admit({ ...incoming, attachments }, id, assigned);
      };
      const rows = store.get(assigned, id);
      if (rows.every((row) => row.state === 'confirmed')) {
        // Готовый текст проходит немедленно даже при занятом локальном движке.
        void finish(rows).catch(() => {});
      } else if (queue.length < 32) enqueue({ scope: assigned, id, current, finish });
      else {
        for (const row of rows)
          if (row.state === 'pending') store.save(assigned, id, row.position, { source: 'failed' });
        void finish(store.get(assigned, id)).catch(() => {});
      }
      return staged;
    },
    late(
      scope: ConnectionScope,
      message: VoiceSource,
      attachments: IncomingMessage['attachments'],
    ) {
      if (!signal.aborted) return store.late(scope, message, inputs(attachments));
    },
    async run() {
      let scan = 0;
      while (!signal.aborted) {
        if (options.ready() && performance.now() >= scan && queue.length < 32) {
          scan = performance.now() + 5000;
          for (const scope of options.scopes()) {
            try {
              for (const id of store.pending(scope)) {
                if (queue.length >= 32) break;
                // После перезапуска результат пополняет историю без запуска ответа или команды.
                enqueue({ scope: store.assignment(scope, id), id, current: options.ready });
              }
            } catch {
              /* Поколение могло смениться до чтения очереди. */
            }
          }
        }
        const job = queue.shift();
        if (job) {
          try {
            await process(job);
          } catch {
            /* Отзыв доступа прерывает только эту запись. */
          } finally {
            scheduled.delete(job.id);
          }
          continue;
        }
        const wait = new AbortController();
        wake = () => wait.abort();
        await delay(1000, undefined, { signal: AbortSignal.any([signal, wait.signal]) }).catch(
          () => {},
        );
        wake = undefined;
      }
    },
  };
}
