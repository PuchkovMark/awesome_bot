import { randomInt } from 'node:crypto';
import type { ConnectionScope } from '../contracts/index';
import type { VoicePublication, VoiceTranscript } from '../contracts/voice-message';
import type { SpeechUsage } from '../speech/openai';
import { historySourcesVisible } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import type { Storage } from './types';
import { requireInput } from './validation';

interface SpeechJob {
  readonly text: string | null;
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
      SELECT v.text,v.source_ids AS context,v.selected_id AS selectedId,v.attachment,v.send_id AS sendId,
      v.attempted_at AS attemptedAt,v.observed_through AS observedThrough,v.receipt,v.confirmed
      FROM speech_jobs v JOIN queue_jobs q ON q.id=v.job_id WHERE q.chat_id=? AND q.generation=? AND q.id=?`,
          )
          .get(scope.chatId, scope.generation, jobId) as SpeechJob | undefined,
    );
  }
  return {
    currentSources,
    recording(scope: ConnectionScope, id: number) {
      return lifecycle.transaction(scope, (db) => {
        if (!historySourcesVisible(db, scope.chatId, [id])) return undefined;
        const row = db
          .prepare(
            `
          SELECT reference,transcript_state AS state,transcript_text AS text,recognition
          FROM message_voice_recordings WHERE chat_id=? AND generation=? AND message_id=?`,
          )
          .get(scope.chatId, scope.generation, id) as
          | {
              reference: string | null;
              state: VoiceTranscript['state'];
              text: string | null;
              recognition: string | null;
            }
          | undefined;
        if (!row) return;
        const transcript: VoiceTranscript =
          row.state === 'ready' ? { state: 'ready', text: row.text! } : { state: row.state };
        return {
          ...(row.reference === null ? {} : { reference: row.reference }),
          transcript,
          recognition: row.recognition,
        };
      });
    },
    saveRecognition(scope: ConnectionScope, id: number, text: string) {
      return lifecycle.transaction(
        scope,
        (db) =>
          historySourcesVisible(db, scope.chatId, [id]) &&
          db
            .prepare(
              `UPDATE message_voice_recordings SET recognition=?
          WHERE chat_id=? AND generation=? AND message_id=? AND recognition IS NULL`,
            )
            .run(text, scope.chatId, scope.generation, id).changes === 1,
      );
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
    ) {
      return lifecycle.transaction(scope, (db) => {
        if (!job(scope, jobId) || !historySourcesVisible(db, scope.chatId, sourceIds)) return false;
        return (
          db
            .prepare(
              `UPDATE speech_jobs SET text=?,source_ids=?,selected_id=?
          WHERE job_id=? AND source_ids='[]' AND attempted_at IS NULL AND confirmed=0`,
            )
            .run(text, JSON.stringify(sourceIds), selectedId, jobId).changes === 1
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
                'UPDATE speech_jobs SET confirmed=1,text=NULL,attachment=NULL WHERE job_id=? AND receipt=? AND confirmed=0',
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
