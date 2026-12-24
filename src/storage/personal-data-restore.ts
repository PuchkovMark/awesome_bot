import { eraseParticipantActivity } from './participant-activity-store';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import {
  confirmDeletion,
  purgePersonalMessages,
  invalidateDependentData,
} from './personal-deletion';
import { reconcileDisputes } from './personal-dispute-restore';
import { reconcileStagedProfileUpdates } from './profile-update-restore';
import { reconcileStagedDepartures } from './participant-departure-restore';
import { reconcileStagedQuestionnaires } from './questionnaire-profile-restore';
import { migrate } from './migrate';
import { requireInput, timestamp } from './validation';

/** Вход для будущего восстановления F9.3. Файл ещё изолирован от приложения. */
export function reconcileStagedPersonalData(staged: Database, newer: Database, now: number) {
  requireInput(
    staged.name !== newer.name &&
      newer.readonly &&
      !staged.inTransaction &&
      staged.pragma('foreign_keys', { simple: true }) === 1,
  );
  timestamp(now);
  newer.transaction(() => reconcileSnapshot(staged, newer, now)).deferred();
}

function reconcileSnapshot(staged: Database, newer: Database, now: number) {
  const currentScope = newer.prepare(
    'SELECT 1 FROM chat_connections WHERE chat_id=? AND generation=?',
  );
  for (const row of staged.prepare('SELECT chat_id,generation FROM chat_connections').all() as {
    chat_id: string;
    generation: number;
  }[])
    requireInput(currentScope.get(row.chat_id, row.generation));
  const deletions = newer
    .prepare(
      `SELECT code,chat_id AS chatId,generation,user_id AS userId,requested_at,request_event,confirmed_at
    FROM personal_deletions WHERE confirmed_at IS NOT NULL ORDER BY confirmed_at,code`,
    )
    .all() as (ConnectionScope & {
    code: string;
    userId: UserId;
    requested_at: number;
    request_event: string;
    confirmed_at: number;
  })[];
  staged
    .transaction(() => {
      migrate(staged);
      // Кеш пересобирается из журнала после сверки видимости и границ хранения.
      staged.prepare('DELETE FROM chat_summaries').run();
      staged.prepare('DELETE FROM recap_clarifications').run();
      staged.prepare('DELETE FROM profile_command_lists').run();
      staged
        .prepare(
          'UPDATE questionnaire_management_prompts SET user_id=NULL,attempt=NULL,expires_at=0',
        )
        .run();
      staged
        .prepare(
          'UPDATE questionnaire_editor_prompts SET actor_id=NULL,shown_revision=NULL WHERE actor_id IS NOT NULL',
        )
        .run();
      staged
        .prepare(
          'UPDATE chat_passport_prompts SET actor_id=NULL,action=NULL,revision=NULL,expires_at=NULL WHERE actor_id IS NOT NULL',
        )
        .run();
      const admitted = deletions.filter((operation) => {
        const existing = staged
          .prepare('SELECT generation FROM chat_connections WHERE chat_id=?')
          .get(operation.chatId) as { generation: number } | undefined;
        if (!existing) return false;
        requireInput(existing.generation === operation.generation);
        return true;
      });
      for (const operation of admitted) {
        staged
          .prepare(
            `INSERT OR IGNORE INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES(?,?,?,?,?,?)`,
          )
          .run(
            operation.code,
            operation.chatId,
            operation.generation,
            operation.userId,
            operation.request_event,
            operation.requested_at,
          );
        requireInput(
          staged
            .prepare(
              `SELECT 1 FROM personal_deletions WHERE code=@code AND chat_id=@chatId AND generation=@generation
            AND user_id=@userId AND request_event=@request_event AND requested_at=@requested_at
            AND (confirmed_at IS NULL OR confirmed_at=@confirmed_at)`,
            )
            .get(operation),
        );
        reconcileDisputes(staged, newer, operation, now);
        confirmDeletion(
          staged,
          operation,
          operation.userId,
          operation.code,
          operation.confirmed_at,
          operation.request_event.startsWith('tui/') ? 'tui' : 'vk',
        );
        requireInput(
          staged
            .prepare('SELECT 1 FROM personal_deletions WHERE code=? AND confirmed_at=?')
            .get(operation.code, operation.confirmed_at),
        );
      }
      for (const operation of admitted) {
        // Поздняя жалоба не меняет границу, с которой подтверждение удаления скрывало старые ответы.
        eraseParticipantActivity(staged, operation, operation.userId);
        staged
          .prepare(
            `INSERT OR IGNORE INTO personal_hidden_messages(message_id,code,disputed)
          SELECT m.id,c.code,1 FROM personal_dispute_cases c JOIN messages m ON m.platform_message_id=c.platform_message_id
          WHERE c.code=? AND c.state IN ('open','legacy_open') AND m.chat_id=?`,
          )
          .run(operation.code, operation.chatId);
        const rows = newer
          .prepare(
            `SELECT m.platform_message_id AS id,h.disputed FROM personal_hidden_messages h JOIN messages m ON m.id=h.message_id WHERE h.code=?`,
          )
          .all(operation.code) as { id: string; disputed: number }[];
        for (const row of rows)
          staged
            .prepare(
              `INSERT INTO personal_hidden_messages(message_id,code,disputed)
          SELECT id,?,? FROM messages WHERE chat_id=? AND platform_message_id=?
          ON CONFLICT(message_id,code) DO UPDATE SET disputed=min(disputed,excluded.disputed)`,
            )
            .run(operation.code, row.disputed, operation.chatId, row.id);
        const deleted = newer
          .prepare(
            'SELECT platform_message_id FROM history_deleted_inputs WHERE chat_id=? AND generation=?',
          )
          .pluck()
          .all(operation.chatId, operation.generation) as string[];
        for (const id of deleted) {
          staged
            .prepare(
              `INSERT OR IGNORE INTO history_deleted_inputs SELECT chat_id,generation,? FROM chat_connections WHERE chat_id=? AND generation=?`,
            )
            .run(id, operation.chatId, operation.generation);
          staged
            .prepare(
              `INSERT OR REPLACE INTO personal_hidden_messages SELECT id,?,0 FROM messages WHERE chat_id=? AND platform_message_id=? AND EXISTS(SELECT 1 FROM personal_deletions WHERE code=?)`,
            )
            .run(operation.code, operation.chatId, id, operation.code);
        }
        invalidateDependentData(staged, operation.chatId, operation.code);
        staged
          .prepare(
            `UPDATE personal_deletions SET verified_at=NULL WHERE code=@code
          AND EXISTS(SELECT 1 FROM personal_hidden_messages WHERE code=@code)`,
          )
          .run({ code: operation.code });
      }
      const choices = newer.prepare('SELECT * FROM personal_profile_choices').all() as {
        chat_id: string;
        generation: number;
        user_id: string;
        disabled_at: number;
        purged_at: number | null;
      }[];
      for (const choice of choices) {
        const saved = staged
          .prepare(
            `INSERT OR REPLACE INTO personal_profile_choices
          SELECT chat_id,generation,@user_id,@disabled_at,@purged_at FROM chat_connections WHERE chat_id=@chat_id AND generation=@generation`,
          )
          .run(choice);
        if (
          saved.changes &&
          (choice.purged_at !== null || now - choice.disabled_at >= 7 * 86400000)
        ) {
          staged
            .prepare(
              'DELETE FROM questionnaire_progress WHERE chat_id=? AND generation=? AND user_id=?',
            )
            .run(choice.chat_id, choice.generation, choice.user_id);
          staged
            .prepare('DELETE FROM profile_facts WHERE chat_id=? AND user_id=?')
            .run(choice.chat_id, choice.user_id);
          staged
            .prepare(
              'DELETE FROM address_preferences WHERE chat_id=? AND generation=? AND user_id=?',
            )
            .run(choice.chat_id, choice.generation, choice.user_id);
          staged
            .prepare('DELETE FROM participant_profiles WHERE chat_id=? AND user_id=?')
            .run(choice.chat_id, choice.user_id);
        }
      }
      while (purgePersonalMessages(staged, now) > 0) {
        /* Проверяем следующую порцию внутри той же изолированной операции. */
      }
      reconcileStagedDepartures(staged, newer, now);
      reconcileStagedQuestionnaires(staged, newer);
      reconcileStagedDrawings(staged, newer, now);
      // Восстановление снимка не возобновляет выбор и не возвращает снятое изображение.
      staged.prepare('DELETE FROM questionnaire_picture_choices').run();
      const livePictures = newer
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='questionnaire_pictures'")
        .get()
        ? newer.prepare(
            'SELECT 1 FROM questionnaire_pictures WHERE chat_id=? AND generation=? AND user_id=? AND attempt IS ? AND revision=? AND image IS NOT NULL',
          )
        : undefined;
      const discard = staged.prepare(
        'DELETE FROM questionnaire_pictures WHERE chat_id=? AND generation=? AND user_id=?',
      );
      for (const row of staged
        .prepare(
          'SELECT chat_id,generation,user_id,attempt,revision FROM questionnaire_pictures WHERE image IS NOT NULL',
        )
        .all() as {
        chat_id: string;
        generation: number;
        user_id: string;
        attempt: string | null;
        revision: string;
      }[]) {
        const key = [row.chat_id, row.generation, row.user_id];
        if (!livePictures?.get(...key, row.attempt, row.revision)) discard.run(...key);
      }
      reconcileStagedProfileUpdates(staged, newer, now);
      restrictRestoredAudience(staged, newer);
      for (const operation of admitted) {
        requireInput(
          !staged
            .prepare(
              `SELECT 1 FROM personal_visible_messages m JOIN personal_deletions d ON d.chat_id=m.chat_id AND d.user_id=m.user_id
        WHERE d.code=? AND m.id<=d.cutoff_id AND m.role='user' LIMIT 1`,
            )
            .get(operation.code),
        );
      }
    })
    .immediate();
}

// При независимом обновлении снимка и рабочей БД их прежние границы
// показа могли отличаться. Для сохранившихся материалов выбираем более узкие.
function restrictRestoredAudience(staged: Database, newer: Database) {
  if (!newer.prepare("SELECT 1 FROM sqlite_schema WHERE name='legacy_member_fields'").get()) return;
  const field = staged.prepare(`INSERT OR IGNORE INTO legacy_member_fields
    SELECT id FROM profile_facts WHERE id=@id AND chat_id=@chat_id AND generation=@generation AND user_id=@user_id`);
  const fields =
    newer.prepare(`SELECT f.id,f.chat_id,f.generation,f.user_id FROM legacy_member_fields h
    JOIN profile_facts f ON f.id=h.fact_id`);
  for (const row of fields.iterate()) field.run(row);
  const picture = staged.prepare(`INSERT OR IGNORE INTO legacy_member_pictures
    SELECT chat_id,generation,user_id,revision FROM questionnaire_pictures
    WHERE chat_id=@chat_id AND generation=@generation AND user_id=@user_id AND revision=@revision`);
  for (const row of newer
    .prepare('SELECT chat_id,generation,user_id,revision FROM legacy_member_pictures')
    .iterate())
    picture.run(row);
  // reconcileStagedDrawings уже проверил автора, чат и исходную просьбу.
  const drawing = staged.prepare(`INSERT INTO legacy_drawing_audience
    SELECT id,@chat_only FROM drawing_archive WHERE id=@drawing_id
    ON CONFLICT(drawing_id) DO UPDATE SET chat_only=min(chat_only,excluded.chat_only)`);
  for (const row of newer
    .prepare('SELECT drawing_id,chat_only FROM legacy_drawing_audience')
    .iterate())
    drawing.run(row);
}

// Снимок не должен возвращать удалённые работы и привязки к отозванным сообщениям.
function reconcileStagedDrawings(staged: Database, newer: Database, now: number) {
  staged.prepare('DELETE FROM drawing_archive WHERE expires_at<=?').run(now);
  staged.prepare('DELETE FROM drawing_archive_gaps WHERE created_at<=?').run(now - 30 * 86400000);
  if (!newer.prepare("SELECT 1 FROM sqlite_schema WHERE name='drawing_archive'").get()) {
    staged.prepare('DELETE FROM drawing_archive').run();
    return;
  }
  const current = newer.prepare(
    'SELECT 1 FROM drawing_archive WHERE id=@id AND chat_id=@chat_id AND generation=@generation AND user_id=@user_id AND request_id=@request_id AND created_at=@created_at AND delivery=@delivery AND expires_at>@now',
  );
  const remove = staged.prepare('DELETE FROM drawing_archive WHERE id=?');
  for (const row of staged
    .prepare(
      'SELECT id,chat_id,generation,user_id,request_id,created_at,delivery FROM drawing_archive',
    )
    .all() as { id: number }[]) {
    if (!current.get({ ...row, now })) remove.run(row.id);
  }
  const published = newer.prepare(
    'SELECT 1 FROM drawing_publications WHERE drawing_id=? AND answer_id=? AND position=?',
  );
  const forget = staged.prepare(
    'DELETE FROM drawing_publications WHERE drawing_id=? AND answer_id=?',
  );
  for (const row of staged
    .prepare('SELECT drawing_id,answer_id,position FROM drawing_publications')
    .all() as { drawing_id: number; answer_id: number; position: number }[]) {
    if (!published.get(row.drawing_id, row.answer_id, row.position))
      forget.run(row.drawing_id, row.answer_id);
  }
}
