import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate } from '../src/storage/migrate';
const tables = [
  'participant_sync',
  'participant_events',
  'personal_reminder_timezones',
  'personal_reminders',
  'personal_reminder_inputs',
  'personal_reminder_parts',
  'autonomous_reply_parts',
  'autonomous_questions',
  'chat_author_labels',
  'chat_token_budgets',
  'token_budget_attempts',
  'response_rate_clock',
  'response_rate_publications',
  'mention_flood_state',
  'mention_flood_inputs',
  'history_retention_policy',
  'history_retention_boundaries',
  'history_deleted_inputs',
  'history_clear_requests',
  'request_quota_admissions',
  'autonomous_quota_reservations',
  'chat_controls',
  'chat_control_commands',
  'admin_recovery_operations',
  'admin_observations',
  'admin_presence',
  'disclosure_versions',
  'disclosure_publications',
  'connection_membership_signals',
  'response_traces',
  'notice_periods',
  'queue_jobs',
  'queue_turns',
  'queue_lease',
  'global_content_versions',
  'local_content_versions',
  'chat_content_selections',
  'global_prompt_selection',
  'bot_admin_controls',
  'bot_admin_grants',
  'bot_admin_revocation_audit',
  'bot_admin_revocations',
  'chat_connections',
  'chat_participants',
  'chats',
  'lifecycle_clock',
  'messages',
  'messages_fts',
  'messages_fts_config',
  'messages_fts_data',
  'messages_fts_docsize',
  'messages_fts_idx',
  'participant_profiles',
  'profile_facts',
  'schema_migrations',
  'sqlite_sequence',
];
const others = [
  'personal_reminders_scope',
  'personal_reminders_due',
  'personal_reminders_expiry',
  'personal_reminders_drafts',
  'personal_reminder_inputs_target',
  'autonomous_parts_reservation',
  'autonomous_questions_due',
  'messages_initiative_bots',
  'token_budget_by_chat',
  'token_budget_expiry',
  'response_rate_by_chat',
  'response_rate_expiry',
  'mention_flood_by_chat',
  'mention_flood_expiry',
  'history_clear_initiator',
  'messages_retention_chat_id',
  'messages_retention_time',
  'profile_fact_message_source',
  'history_clear_grant_loss',
  'history_clear_revocation',
  'history_clear_disabled',
  'request_quota_by_chat',
  'request_quota_by_user',
  'request_quota_expiry',
  'autonomous_quota_open',
  'autonomous_quota_by_chat',
  'autonomous_quota_expiry',
  'admin_recovery_scope',
  'disclosure_publications_scope',
  'queue_trace_reference',
  'response_traces_expiry',
  'response_traces_latest',
  'messages_context_order',
  'context_messages',
  'messages_queue_reference',
  'queue_pending',
  'chat_connections_scope',
  'bot_admin_protected',
  'messages_chat_time',
  'profile_facts_participant',
  'messages_ai',
  'messages_ad',
  'messages_au',
];
function unknownObjects(db: Database.Database) {
  return (
    db
      .prepare("SELECT name,type FROM sqlite_schema WHERE name NOT LIKE 'sqlite_autoindex%'")
      .all() as { name: string; type: string }[]
  ).filter((o) => !(o.type === 'table' ? tables : others).includes(o.name));
}
test('все таблицы, FTS, индексы и триггеры классифицированы; новая сущность требует расширить очистку', () => {
  const db = new Database(':memory:');
  try {
    migrate(db);
    expect(unknownObjects(db)).toEqual([]);
    db.exec('CREATE TABLE new_chat_data(chat_id TEXT,value TEXT)');
    expect(unknownObjects(db)).toEqual([{ name: 'new_chat_data', type: 'table' }]);
  } finally {
    db.close();
  }
});
