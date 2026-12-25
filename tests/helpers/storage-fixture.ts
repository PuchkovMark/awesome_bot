import type Database from 'better-sqlite3';
import { migrations } from '../../src/storage/migrations/index';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function storageFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'awesome-storage-'));
  return {
    directory,
    path: join(directory, 'test.sqlite'),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

// Возвращаем только конечные ссылки тестовой базы к форме 119, чтобы
// следующая миграция действительно началась с прежней схемы.
function removeMessageReferences(db: Database.Database) {
  const tables = db
    .prepare(
      `SELECT DISTINCT t.name FROM sqlite_schema t,pragma_foreign_key_list(t.name) f
    WHERE t.type='table' AND f."table"='message_references'`,
    )
    .pluck()
    .all() as string[];
  for (const table of tables) {
    const [definition, ...objects] = db
      .prepare(
        `SELECT sql FROM sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL
      AND name NOT IN (?,?) ORDER BY rowid`,
      )
      .pluck()
      .all(table, 'link_' + table + '_insert', 'link_' + table + '_update') as string[];
    db.exec(`CREATE TEMP TABLE old_links AS SELECT * FROM ${table};
      DROP TABLE ${table};
      ${definition!.replaceAll('REFERENCES message_references(', 'REFERENCES messages(')};
      INSERT INTO ${table} SELECT * FROM old_links;
      DROP TABLE temp.old_links;
      ${objects.join(';\n')};`);
  }
  db.exec(
    "DROP INDEX queue_initiative_reference; DROP TABLE message_references; DELETE FROM schema_migrations WHERE name='message-references'",
  );
}

export function removeSemanticHistorySchema(db: Database.Database) {
  // Восстанавливаем форму таблиц до отделения приветствий, без новых данных.
  db.exec(`
    DROP TRIGGER questionnaire_operation_hide;
    DROP TABLE questionnaire_operations;
    DROP TRIGGER birthday_deliveries_forget;
    DROP TRIGGER birthday_schedule_timezone;
    DROP TRIGGER birthday_schedule_changed;
    DROP TRIGGER birthday_schedule_choice;
    DROP TABLE birthday_deliveries;
    DROP TABLE birthday_schedules;
    DROP TRIGGER birthday_choices_forget;
    DROP TABLE birthday_choices;
    DROP TRIGGER command_request_detach;
    DROP TRIGGER command_request_changed;
    DROP TRIGGER command_request_hide;
    DROP TRIGGER command_request_departure;
    DROP TABLE command_requests;
    DELETE FROM schema_migrations WHERE version IN (151,152,153,154,155);
    DROP TRIGGER memory_retired_hide;
    DROP TRIGGER memory_retired_detach;
    DROP TRIGGER memory_retired_edit;
    DROP TABLE memory_retired_sources;
    DROP TRIGGER memory_reflection_close;
    DROP TRIGGER memory_reflection_superseded;
    DROP TABLE memory_reflections;
    DROP TRIGGER memory_delete;
    DROP TRIGGER memory_edit;
    DROP TRIGGER memory_hide;
    DROP TRIGGER memory_exclude;
    DROP TRIGGER memory_recovery;
    DROP TRIGGER memory_detach;
    DROP TABLE memory_sources;
    DROP TABLE memory_facts;
    DROP VIEW mastra_recap_workflows;
    DROP INDEX mastra_recap_pending;
    ALTER TABLE chat_summaries DROP COLUMN workflow_access;
    DELETE FROM schema_migrations WHERE version IN (147,148,149,150);
    DROP TRIGGER forget_picture_audience;
    DROP TABLE legacy_member_fields;
    DROP TABLE legacy_member_pictures;
    DROP TABLE legacy_drawing_audience;
    DROP TABLE chat_introductions;
    DROP TABLE historical_deliveries;
    ALTER TABLE routing_diagnostics DROP COLUMN restriction;
    ${migrations[13]!.sql}
    ALTER TABLE disclosure_versions ADD COLUMN profile_notice TEXT;
    ${migrations[80]!.sql}
    ${migrations[84]!.sql}
    ALTER TABLE disclosure_publications ADD COLUMN wording_prefix TEXT;
    ALTER TABLE disclosure_publications ADD COLUMN wording_failed_at INTEGER;
    ALTER TABLE greeting_windows ADD COLUMN invitation_disclosure INTEGER;
    ALTER TABLE autonomous_questions ADD COLUMN disclosure_version INTEGER;
    ALTER TABLE group_reply_assessments ADD COLUMN disclosure_version INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE message_voice_recordings ADD COLUMN disclosure_version INTEGER;
  `);
  // Перед пересозданием старых таблиц убираем новые зависимости кабинета.
  const triggers = db
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type='trigger' AND (
        name GLOB 'member_event_*' OR name GLOB 'cabinet_revision_*' OR name GLOB 'cabinet_activity_*'
        OR name GLOB 'participant_recheck_*' OR name GLOB 'participant_missing_*'
        OR name GLOB 'drawing_*' OR name GLOB 'questionnaire_picture_*')`,
    )
    .pluck()
    .all() as string[];
  for (const name of triggers) db.exec('DROP TRIGGER "' + name.replaceAll('"', '""') + '"');
  db.exec(`
    DROP TRIGGER author_work_done;
    DROP TRIGGER author_work_drop;
    DROP TABLE author_work_checks;
    DROP TABLE author_work_links;
    DROP TABLE author_work_pauses;
    ALTER TABLE queue_jobs DROP COLUMN author_probe;
    ALTER TABLE queue_jobs DROP COLUMN author_reserve;
    ALTER TABLE queue_jobs DROP COLUMN author_revision;
    DROP TABLE summary_wait;
    DROP TABLE token_work_intervals;
    DROP TABLE token_work_reports;
    DROP TABLE model_cost_details;
    DROP TRIGGER questionnaire_forget_revision;
    ALTER TABLE questionnaire_management_prompts DROP COLUMN target_revision;
    DROP TABLE questionnaire_show_receipts;
    DROP TABLE questionnaire_answer_evidence;
    DROP TABLE member_events;
    DROP TABLE member_events_start;
    DROP TABLE submitted_questionnaire_fields;
    DROP INDEX submitted_questionnaire_source;
    DROP TABLE questionnaire_picture_choices;
    DROP TABLE questionnaire_pictures;
    DROP TABLE drawing_publications;
    DROP TABLE drawing_archive;
    DROP TABLE drawing_archive_gaps;
    DROP TABLE participant_history_missing;
    DROP TABLE participant_history_rechecks;
    DROP TABLE tool_activity;
    DROP TABLE tool_activity_start;
    DROP TABLE mute_warnings;
    DROP TABLE moderation_confirmations;
    DROP TABLE restriction_attempts;
    DROP TABLE chat_restrictions;
    DROP TABLE cabinet_pins;
    DROP TRIGGER cabinet_poll_privacy;
    DROP TABLE cabinet_polls;
    DROP TABLE cabinet_topic_targets;
    DROP TABLE cabinet_control_requests;
    DROP TABLE cabinet_control_versions;
    DROP TABLE document_quota_exceptions;
    ALTER TABLE group_reminders DROP COLUMN wording_retry_at;
    ALTER TABLE group_reminders DROP COLUMN wording_attempts;
    DELETE FROM schema_migrations WHERE version BETWEEN 123 AND 146;
  `);
  db.exec('ALTER TABLE speech_jobs DROP COLUMN wording_version');
  db.exec(
    'ALTER TABLE disclosure_publications DROP COLUMN wording_prefix; ALTER TABLE disclosure_publications DROP COLUMN wording_failed_at',
  );
  db.exec(
    "DROP TABLE persona_wordings; DELETE FROM schema_migrations WHERE name='persona-wordings'",
  );
  db.exec(
    "DROP TRIGGER product_conditions_amend; DROP TRIGGER product_conditions_done; DROP TRIGGER product_conditions_revoke; DROP TABLE product_conditions; DELETE FROM schema_migrations WHERE name='product-conditions'",
  );
  removeMessageReferences(db);
  db.exec(`
    DROP TRIGGER task_choice_done;
    DROP TABLE long_task_edits;
    DROP TABLE task_choices;
    DELETE FROM schema_migrations WHERE name IN ('meme-scenes','task-choice');
    DROP INDEX recap_usage_expiry;
    DROP TABLE recap_usage;
    DROP TRIGGER finish_recap_continuation;
    DROP TABLE recap_continuations;
    DROP TRIGGER invalidate_recap_edit;
    DROP INDEX recap_period_parts;
    ALTER TABLE chat_summaries DROP COLUMN recap_pending;
    ALTER TABLE chat_summaries DROP COLUMN recap_facts;
    ALTER TABLE chat_summaries DROP COLUMN recap_model;
    ALTER TABLE chat_summaries DROP COLUMN recap_format;
    DELETE FROM schema_migrations WHERE name='recap-checkpoints';
    DROP TRIGGER long_disabled;
    DROP TRIGGER long_boundary_added;
    DROP TRIGGER long_boundary_updated;
    DROP TRIGGER long_source_hidden;
    DROP TRIGGER long_source_revoked;
    DROP TRIGGER long_source_revoked_update;
    DROP TRIGGER long_chat_disabled;
    DROP TRIGGER long_private_deleted;
    DROP TRIGGER long_source_deleted;
    DROP TRIGGER long_source_updated;
    DROP TABLE long_task_sources;
    DROP TABLE long_task_sections;
    DROP TABLE long_tasks;
    DELETE FROM schema_migrations WHERE name='long-tasks';
    DROP TABLE delegation_operations;
    DELETE FROM schema_migrations WHERE name='delegation-operations';
    DROP VIEW context_recap_messages;
    DROP VIEW context_visible_messages;
    DROP TRIGGER private_reminder_changed;
    DROP TRIGGER private_note_expired;
    DROP TRIGGER private_note_changed;
    DROP TRIGGER private_note_hidden;
    DROP TRIGGER private_note_revoked;
    DROP TRIGGER private_note_revoked_update;
    DROP TRIGGER private_confirmation_disabled;
    DROP TABLE private_context_reads;
    DROP TABLE private_note_sources;
    DROP TABLE private_context_notes;
    DROP TABLE private_context_confirmations;
    DROP TABLE private_context_reminders;
    DROP TABLE private_context_messages;
    DROP TABLE private_contexts;
    DROP TABLE private_context_heads;
    DELETE FROM schema_migrations WHERE name='private-contexts';
    DROP TRIGGER reminder_destinations_clear;
    DROP TRIGGER reminder_destinations_reset;
    DROP TRIGGER reminder_destinations_hide;
    DROP TRIGGER reminder_destinations_deleted;
    DROP TRIGGER reminder_destinations_edited;
    DROP TABLE reminder_destinations;
    ALTER TABLE group_reminders DROP COLUMN personal_reply;
    ALTER TABLE group_reminders DROP COLUMN request_digest;
    ALTER TABLE group_reminders DROP COLUMN reply_sources;
    DELETE FROM schema_migrations WHERE name='reminder-destination';
    DROP TRIGGER shown_hide;
    DROP TRIGGER shown_confirm;
    DROP TRIGGER shown_deleted;
    DROP TRIGGER shown_changed;
    DROP TRIGGER shown_dependent;
    DROP TABLE shown_selections;
    DELETE FROM schema_migrations WHERE name='shown-selections';
    DROP TRIGGER attachment_hide;
    DROP TRIGGER attachment_hidden;
    DROP TRIGGER attachment_deleted;
    DROP TRIGGER attachment_updated;
    DROP TABLE message_attachments;
    DELETE FROM schema_migrations WHERE name='message-attachments';
    DROP TRIGGER poll_hide; DROP TRIGGER poll_confirm_hide; DROP TRIGGER poll_remove; DROP TRIGGER poll_update;
    DROP TRIGGER poll_forget_voter; DROP TRIGGER poll_vote_remove;
    DROP TABLE chat_poll_votes; DROP TABLE chat_poll_events; DROP TABLE chat_polls;
    DELETE FROM schema_migrations WHERE name='chat-polls';
    DROP TRIGGER pin_hide; DROP TRIGGER pin_hidden; DROP TRIGGER pin_delete;
    DROP TRIGGER pin_update; DROP TRIGGER pin_text_update; DROP TABLE pin_requests;
    DELETE FROM schema_migrations WHERE name='pin-requests';
    DROP TRIGGER reply_source_delete;
    DROP TRIGGER reply_hide;
    DROP TRIGGER reply_hidden;
    DROP TRIGGER reply_delete;
    DROP TRIGGER reply_update;
    DROP TABLE ordinary_replies;
    DROP TABLE reply_actions;
    DELETE FROM schema_migrations WHERE name='reply-actions';
    DROP TRIGGER IF EXISTS card_selection_delete;
    DROP TRIGGER expire_card_connection;
    DROP TRIGGER expire_card_pause;
    DROP TRIGGER expire_card_pause_initial;
    DROP TABLE reply_cards;
    DELETE FROM schema_migrations WHERE name='reply-cards';
    DROP TRIGGER voice_hide;
    DROP TRIGGER voice_pause;
    DROP TRIGGER voice_projection_erasure;
    DELETE FROM schema_migrations WHERE name='recording-transcripts';
    DROP TRIGGER research_hide;
    DROP TRIGGER research_confirm_hide;
    DROP TRIGGER research_platform_delete;
    DROP TRIGGER research_platform_update;
    DROP TRIGGER research_dependency_delete;
    DROP TABLE search_research_requests;
    DROP TABLE search_research_unverified;
    DROP TABLE search_research_charges;
    DELETE FROM schema_migrations WHERE version=105;
    DROP TRIGGER web_product_source_delete;
    DROP TABLE web_product_lists;
    DELETE FROM schema_migrations WHERE version=104;
    DROP TABLE vk_owner_parts;
    DROP TABLE vk_owner_routes;
    ALTER TABLE vk_private_links DROP COLUMN route_key;
    ALTER TABLE messages DROP COLUMN forwarded_sources;
    ALTER TABLE vk_private_links DROP COLUMN stalled;
    ALTER TABLE vk_private_routes DROP COLUMN parts;
    ALTER TABLE vk_private_routes DROP COLUMN timed_out;
    ALTER TABLE vk_private_routes DROP COLUMN issued;
    ALTER TABLE vk_private_routes DROP COLUMN accepted_at;
    DROP TRIGGER routing_hidden;
    DROP TRIGGER routing_recovery;
    DROP TRIGGER routing_recovery_update;
    DROP TABLE routing_diagnostics;
    ALTER TABLE queue_jobs DROP COLUMN correction_source;
    ALTER TABLE queue_jobs DROP COLUMN correction_frontier;
    DROP INDEX group_reply_choice;
    ALTER TABLE group_reply_assessments DROP COLUMN followup_question;
    DROP TABLE group_choices;
    DELETE FROM schema_migrations WHERE version BETWEEN 97 AND 103;`);
  db.exec(
    'DROP TRIGGER pending_web_photos_hide; DROP TRIGGER pending_web_photos_hidden; DROP TRIGGER pending_web_photos_delete; DROP TRIGGER pending_web_photos_source; DROP TRIGGER pending_web_photos_source_update; DROP TABLE pending_web_photos; ALTER TABLE image_generation_requests DROP COLUMN caption; DELETE FROM schema_migrations WHERE version=96',
  );
  for (const name of db
    .prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'cabinet_live_*'")
    .pluck()
    .all() as string[])
    db.exec('DROP TRIGGER ' + name);
  db.exec('DROP TABLE cabinet_live_versions; DELETE FROM schema_migrations WHERE version=95');
  db.exec(
    'DROP TRIGGER participant_history_identity; DROP TABLE participant_history_receipts; DELETE FROM schema_migrations WHERE version=94',
  );
  db.exec(`DROP TRIGGER participant_activity_start;
    DROP TRIGGER participant_activity_connection; DROP TRIGGER participant_activity_enabled;
    DROP TRIGGER participant_activity_chat_created; DROP TRIGGER participant_observer_tick;
    DROP TABLE participant_activity_gaps; DROP TABLE participant_requests; DROP TABLE participant_movements;
    DROP TABLE participant_activity_collection; DROP TABLE participant_observer_clock;
    DROP INDEX participant_model_tokens; DROP INDEX participant_generator_tokens;
    ALTER TABLE chat_metrics_attempts DROP COLUMN participant_id;
    ALTER TABLE chat_generator_tokens DROP COLUMN participant_id;
    DELETE FROM schema_migrations WHERE version=93;`);
  db.exec(
    'DROP TRIGGER chat_token_collection_start; DROP INDEX chat_metrics_media_tokens; ALTER TABLE chat_metrics_attempts DROP COLUMN media_mask; DROP TABLE chat_generator_tokens; DROP TABLE chat_token_collection; DELETE FROM schema_migrations WHERE version=92',
  );
  db.exec(
    'DROP TRIGGER chat_operation_start; DROP TABLE chat_media_assets; DROP TABLE chat_operation_buckets; DROP TABLE chat_operation_collection; DELETE FROM schema_migrations WHERE version=91',
  );
  db.exec('DROP TABLE chat_image_limit_notices; DELETE FROM schema_migrations WHERE version=90');
  db.exec('DROP TABLE cabinet_resets; DELETE FROM schema_migrations WHERE version=89');
  db.exec(`DROP TRIGGER chat_media_collection_start;
    DROP TABLE chat_media_requests;
    DROP TABLE chat_media_collection;
    ALTER TABLE chat_metrics_buckets DROP COLUMN image_requests;
    ALTER TABLE chat_metrics_buckets DROP COLUMN web_requests;
    DELETE FROM schema_migrations WHERE version=88;
    DROP TABLE vk_private_deliveries;
    DROP TABLE vk_private_routes;
    DROP TABLE vk_private_links;
    DELETE FROM schema_migrations WHERE version=87;
    DROP TRIGGER invalidate_owner_requests;\n    DROP TABLE owner_command_requests;\n    DELETE FROM schema_migrations WHERE version=86;\n    DROP INDEX owner_service_notices_page;
    ALTER TABLE disclosure_publications DROP COLUMN notice_created_at;
    DELETE FROM schema_migrations WHERE version=85;
    DROP TRIGGER group_reminders_boundary;
    DROP TRIGGER group_reminders_new_boundary;
    DROP TABLE reminder_list_disclosures;
    DROP TABLE group_reminder_inputs;
    DROP TABLE group_reminders;
    DROP TRIGGER document_prompts_hide;
    DROP TRIGGER document_prompts_confirm_hide;
    DROP TRIGGER document_prompts_delete;
    DROP TRIGGER document_prompts_update;
    DROP TABLE document_prompts;
    DROP TRIGGER document_quota_release;
    DROP TABLE document_processing_quota;
    DROP TABLE document_request_files;
    DELETE FROM schema_migrations WHERE version BETWEEN 80 AND 84;
    DROP TRIGGER web_source_hide;
    DROP TRIGGER web_source_confirm_hide;
    DROP TRIGGER web_source_platform_delete;
    DROP TRIGGER web_source_platform_update;
    DROP TRIGGER web_source_dependency_delete;
    DROP TABLE web_answer_sources;
    DROP TABLE web_photo_publications;
    DELETE FROM schema_migrations WHERE version=79;
    DROP TRIGGER image_generation_release;
    DROP TRIGGER image_generation_revoke;
    DROP TRIGGER image_generation_hide;
    DROP TRIGGER image_generation_confirm_hide;
    DROP TRIGGER image_generation_platform_delete;
    DROP TRIGGER image_generation_platform_update;
    DROP TABLE image_generation_attempts;
    DROP TABLE image_generation_requests;
    DELETE FROM schema_migrations WHERE version=78;
    DROP TRIGGER document_requests_revocation;
    DROP TRIGGER document_requests_personal_erasure;
    DROP TRIGGER document_requests_confirm_erasure;
    DROP TRIGGER document_requests_platform_delete;
    DROP TRIGGER document_requests_platform_update;
    DROP TABLE document_request_notes;
    DROP TABLE document_requests;
    DROP TRIGGER message_documents_personal_erasure;
    DROP TRIGGER message_documents_confirm_erasure;
    DROP TRIGGER message_documents_platform_delete;
    DROP TRIGGER message_documents_platform_update;
    DROP TABLE message_documents;
    DELETE FROM schema_migrations WHERE version IN (76,77);
    DROP TRIGGER speech_job_source_removed;
    DROP TRIGGER speech_job_source_hidden;
    DROP TRIGGER speech_job_platform_delete;
    DROP TRIGGER speech_job_platform_update;
    DROP TABLE speech_usage;
    DROP TABLE speech_jobs;
    ALTER TABLE queue_jobs DROP COLUMN voice_command;
    DROP TRIGGER message_voice_personal_erasure;
    DROP TRIGGER message_voice_confirm_erasure;
    DROP TRIGGER message_voice_platform_delete;
    DROP TRIGGER message_voice_platform_update;
    DROP TABLE message_voice_recordings;
    DELETE FROM schema_migrations WHERE version IN (74,75);
    DROP TRIGGER message_photos_personal_erasure;
    DROP TRIGGER message_photos_confirm_erasure;
    DROP TRIGGER message_photos_platform_delete;
    DROP TRIGGER message_photos_platform_update;
    DROP TABLE message_photos;
    DELETE FROM schema_migrations WHERE version=73;
    DROP INDEX messages_semantic_replies;
    DROP TRIGGER semantic_history_insert;
    DROP TRIGGER semantic_history_edit;
    DROP TRIGGER semantic_history_hide;
    DROP TRIGGER semantic_history_depart;
    DROP TABLE semantic_history_items;
    DROP TABLE semantic_history_state;
    DELETE FROM schema_migrations WHERE version=72;`);
}
export function removeRecapRequestSchema(db: Database.Database) {
  removeSemanticHistorySchema(db);
  db.exec(`DROP TRIGGER discard_revoked_recap;
    DROP INDEX chat_summary_recap_claim;
    ALTER TABLE recap_clarifications DROP COLUMN timezone;
    ALTER TABLE chat_summaries DROP COLUMN recap_job_id;
    DROP TABLE recap_request_notes;
    DROP TABLE recap_request_parts;
    DROP TABLE recap_requests;
    DELETE FROM schema_migrations WHERE version=71;`);
}
