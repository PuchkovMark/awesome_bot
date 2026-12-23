import { randomInt } from 'node:crypto';
import type { ConnectionScope } from '../contracts/index';
import { recordingTranscripts, speechText } from './recording-transcripts';
import type { VoicePublication } from '../contracts/voice-message';
import { synthesisModel, type SpeechUsage } from '../speech/openai';
import { historySourcesVisible, historyBounds } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import type { Storage } from './types';
import { requireInput } from './validation';

interface SpeechJob {
  readonly text: string | null;
  readonly wordingVersion: string | null;
  readonly selectedId: number | null;
  readonly context: string;
  readonly attachment: string | null;
  readonly sendId: number;
  readonly attemptedAt: number | null;
  readonly observedThrough: string | null;
  readonly receipt: string | null;
  readonly confirmed: number;
}

export function speechStore(storage: Storage) {
  const lifecycle = lifecycleBackend(storage);
  const transcripts = recordingTranscripts(storage);
  function currentSources(scope: ConnectionScope, ids: readonly number[]) {
    return lifecycle.transaction(scope, (db) => historySourcesVisible(db, scope.chatId, ids));
  }
  function job(scope: ConnectionScope, jobId: number) {
    return lifecycle.transaction(
      scope,
      (db) =>
        db
          .prepare(
            `
      SELECT v.text,v.wording_version AS wordingVersion,v.source_ids AS context,v.selected_id AS selectedId,v.attachment,v.send_id AS sendId,
      v.attempted_at AS attemptedAt,v.observed_through AS observedThrough,v.receipt,v.confirmed
      FROM speech_jobs v JOIN queue_jobs q ON q.id=v.job_id WHERE q.chat_id=? AND q.generation=? AND q.id=?`,
          )
          .get(scope.chatId, scope.generation, jobId) as SpeechJob | undefined,
    );
  }
  return {
    currentSources,
    // Прогноз ограничен первым вложением старого платного маршрута, на котором
    // подтверждены локальный результат, допуск очереди и завершение обращения.
    accounting(scope: ConnectionScope, from: number, until: number) {
      requireInput(
        Number.isSafeInteger(from) && Number.isSafeInteger(until) && from >= 0 && from < until,
      );
      return lifecycle.transaction(scope, (db) => {
        const { clearedThrough, expiredThrough } = historyBounds(db, scope.chatId);
        const recordings = db
          .prepare(
            `
          SELECT total(v.duration_ms) FILTER (WHERE v.transcript_text IS NOT NULL) AS platformMs,
            total(v.duration_ms) FILTER (WHERE v.recognition IS NOT NULL) AS localMs,
            total(v.duration_ms) FILTER (WHERE v.state='failed') AS failedMs,
            count(*) FILTER (WHERE v.duration_ms IS NULL) AS unknownDurations,
            count(*) FILTER (WHERE v.state='pending') AS pending,
            count(DISTINCT v.message_id) FILTER (WHERE v.state='confirmed') AS messagesWithText,
            count(DISTINCT v.message_id) FILTER (WHERE v.recognition IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM message_voice_recordings other
              WHERE other.message_id=v.message_id AND other.transcript_text IS NOT NULL
            )) AS addedByLocal,
            total(v.cpu_ms) AS cpuMs,
            total(v.duration_ms) FILTER (WHERE v.recognition IS NOT NULL AND v.previous_request=1 AND EXISTS (
              SELECT 1 FROM queue_jobs j WHERE j.message_id=m.id AND j.chat_id=v.chat_id AND j.generation=v.generation
              AND j.state='terminal' AND j.outcome='completed'
            )) AS estimatedReplacedMs
          FROM message_voice_recordings v JOIN context_visible_messages m ON m.id=v.message_id AND m.chat_id=v.chat_id
          WHERE v.chat_id=? AND v.generation=? AND v.state IN ('pending','confirmed','failed')
            AND m.id>? AND m.timestamp>? AND m.timestamp>=? AND m.timestamp<?`,
          )
          .get(scope.chatId, scope.generation, clearedThrough, expiredThrough, from, until) as {
          platformMs: number;
          localMs: number;
          failedMs: number;
          unknownDurations: number;
          pending: number;
          messagesWithText: number;
          addedByLocal: number;
          cpuMs: number;
          estimatedReplacedMs: number;
        };
        // Бюджет учитывает все прямые обращения чата за тот же интервал. Не
        // приписываем голосовым стоимость соседних текстовых сообщений.
        const budget = db
          .prepare(
            `
          SELECT total(t.input_tokens+t.output_tokens) FILTER (WHERE s.attempt_key IS NULL) AS directModelTokens,
            total(t.input_tokens+t.output_tokens) FILTER (WHERE s.attempt_key IS NOT NULL AND s.model=?) AS synthesisTokens,
            count(*) FILTER (WHERE t.input_tokens IS NULL OR t.output_tokens IS NULL) AS unknownAttempts
          FROM token_budget_attempts t LEFT JOIN speech_usage s USING(chat_id,generation,attempt_key)
          WHERE t.chat_id=? AND t.generation=? AND t.purpose='direct' AND t.admitted_at>=? AND t.admitted_at<?`,
          )
          .get(synthesisModel, scope.chatId, scope.generation, from, until) as {
          directModelTokens: number;
          synthesisTokens: number;
          unknownAttempts: number;
        };
        return { ...recordings, ...budget };
      });
    },
    recording(scope: ConnectionScope, id: number) {
      const rows = transcripts.get(scope, id);
      const first = rows[0];
      return first && { caption: first.caption, text: speechText(rows), rows };
    },
    start(scope: ConnectionScope, jobId: number) {
      return lifecycle.transaction(scope, (db) => {
        db.prepare(
          `INSERT OR IGNORE INTO speech_jobs(job_id,send_id)
          SELECT id,? FROM queue_jobs WHERE chat_id=? AND generation=? AND id=? AND state='running'`,
        ).run(randomInt(1, 0x80000000), scope.chatId, scope.generation, jobId);
        return job(scope, jobId);
      });
    },
    saveMaterial(
      scope: ConnectionScope,
      jobId: number,
      text: string | null,
      sourceIds: readonly number[],
      selectedId: number | null,
      wordingVersion: string | null,
    ) {
      return lifecycle.transaction(scope, (db) => {
        if (!job(scope, jobId) || !historySourcesVisible(db, scope.chatId, sourceIds)) return false;
        return (
          db
            .prepare(
              `UPDATE speech_jobs SET text=?,source_ids=?,selected_id=?,wording_version=?
          WHERE job_id=? AND source_ids='[]' AND attempted_at IS NULL AND confirmed=0`,
            )
            .run(text, JSON.stringify(sourceIds), selectedId, wordingVersion, jobId).changes === 1
        );
      });
    },
    saveAttachment(scope: ConnectionScope, jobId: number, reference: string) {
      requireInput(/^-?[1-9]\d*:[1-9]\d*$/u.test(reference));
      return lifecycle.transaction(
        scope,
        (db) =>
          !!job(scope, jobId) &&
          db
            .prepare(
              `UPDATE speech_jobs SET attachment=?
          WHERE job_id=? AND source_ids<>'[]' AND attachment IS NULL AND confirmed=0`,
            )
            .run(reference, jobId).changes === 1,
      );
    },
    publication(scope: ConnectionScope, jobId: number): VoicePublication | undefined {
      const data = job(scope, jobId);
      if (!data?.attachment || data.confirmed) return;
      let attemptedAt = data.attemptedAt;
      let receipt = data.receipt;
      let observedThrough = data.observedThrough;
      return {
        reference: data.attachment,
        part: {
          sendId: data.sendId,
          get attemptedAt() {
            return attemptedAt;
          },
          get receipt() {
            return receipt;
          },
          get observedThrough() {
            return observedThrough;
          },
          attempted() {
            const now = Date.now();
            observedThrough = lifecycle.transaction(scope, (db) => {
              const latest = db
                .prepare(
                  `SELECT platform_message_id FROM messages
                WHERE chat_id=? ORDER BY id DESC LIMIT 1`,
                )
                .pluck()
                .get(scope.chatId);
              const marker = typeof latest === 'string' ? latest : null;
              requireInput(
                db
                  .prepare(
                    `
                UPDATE speech_jobs SET attempted_at=?,observed_through=?
                WHERE job_id=? AND attempted_at IS NULL AND attachment=? AND confirmed=0`,
                  )
                  .run(now, marker, jobId, data.attachment).changes === 1,
              );
              return marker;
            });
            attemptedAt = now;
          },
          received(messageId) {
            lifecycle.transaction(scope, (db) =>
              requireInput(
                db
                  .prepare(
                    'UPDATE speech_jobs SET receipt=? WHERE job_id=? AND attempted_at IS NOT NULL AND attachment=? AND confirmed=0',
                  )
                  .run(messageId, jobId, data.attachment).changes === 1,
              ),
            );
            receipt = messageId;
          },
        },
      };
    },
    confirm(scope: ConnectionScope, jobId: number, messageId: string) {
      lifecycle.transaction(scope, (db) =>
        requireInput(
          !!job(scope, jobId) &&
            db
              .prepare(
                'UPDATE speech_jobs SET confirmed=1,text=NULL,wording_version=NULL,attachment=NULL WHERE job_id=? AND receipt=? AND confirmed=0',
              )
              .run(jobId, messageId).changes === 1,
        ),
      );
    },
    recordAttempt(scope: ConnectionScope, key: string, model: string) {
      lifecycle.transaction(scope, (db) => {
        db.prepare(
          'INSERT INTO speech_usage(chat_id,generation,attempt_key,model) VALUES(?,?,?,?)',
        ).run(scope.chatId, scope.generation, key, model);
      });
    },
    account(scope: ConnectionScope, key: string, usage: SpeechUsage | undefined) {
      if (!usage) return;
      lifecycle.transaction(scope, (db) => {
        db.prepare(
          `UPDATE speech_usage SET duration_ms=?,audio_output_tokens=?
         WHERE chat_id=? AND generation=? AND attempt_key=?`,
        ).run(
          usage.durationSeconds === undefined ? null : Math.round(usage.durationSeconds * 1000),
          usage.audioOutput ?? null,
          scope.chatId,
          scope.generation,
          key,
        );
      });
    },
  };
}
