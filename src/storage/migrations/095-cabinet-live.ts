// Отметки меняются в той же транзакции, что и источник отчёта. В них нет текстов и идентификаторов участников.
type Source = [table: string, fields: string[], columns?: string[], humanOnly?: boolean];
const sources: Source[] = [
  [
    'messages',
    ['journal'],
    ['role', 'purpose', 'sender_bot', 'timestamp', 'user_id', 'author_name'],
    true,
  ],
  ['participant_history_receipts', ['journal']],
  ['recap_recovery_sources', ['journal'], ['outcome']],
  ['recap_source_exclusions', ['journal']],
  ['connection_source_boundaries', ['journal'], ['message_floor', 'revision']],
  ['history_retention_boundaries', ['journal'], ['cleared_through', 'expired_through']],
  ['personal_hidden_messages', ['journal']],
  ['personal_deletions', ['journal', 'roster'], ['confirmed_at']],
  [
    'participant_departures',
    ['journal', 'roster'],
    ['returned_at', 'purged_at', 'needs_verification'],
  ],
  ['participant_activity_collection', ['journal', 'roster'], ['baseline_at', 'journal_cleared_at']],
  ['participant_activity_gaps', ['journal', 'roster']],
  ['participant_movements', ['roster']],
  ['participant_sync', ['roster'], ['last_complete_at', 'last_attempt_complete', 'needs_sync']],
  ['chat_participants', ['roster'], ['status', 'role']],
  ['participant_requests', ['usage']],
  ['chat_metrics_attempts', ['usage', 'reports']],
  ['chat_generator_tokens', ['usage', 'reports']],
  ['chat_metrics_buckets', ['reports']],
  ['chat_operation_buckets', ['reports']],
  ['chat_media_requests', ['media']],
  ['chat_media_assets', ['reports']],
  ['response_traces', ['diagnostics']],
  ['chat_token_budgets', ['budget'], ['people', 'total_limit', 'initiative_limit']],
  ['token_budget_attempts', ['budget']],
  ['image_generation_attempts', ['budget']],
  ['chat_image_limit_notices', ['budget']],
];
function sourceTriggers([table, fields, columns, humanOnly]: Source) {
  return ['INSERT', 'UPDATE', 'DELETE']
    .map((action) => {
      const row = action === 'DELETE' ? 'OLD' : 'NEW';
      const update = action === 'UPDATE' && columns;
      const chat =
        table === 'personal_hidden_messages'
          ? `(SELECT chat_id FROM messages WHERE id=${row}.message_id)`
          : row + '.chat_id';
      const human = (side: string) =>
        `(${side}.role='user' AND ${side}.purpose='conversation' AND ${side}.sender_bot=0)`;
      const checks = [
        ...(update
          ? [`(${columns!.map((key) => `OLD.${key} IS NOT NEW.${key}`).join(' OR ')})`]
          : []),
        ...(humanOnly
          ? [action === 'UPDATE' ? `(${human('NEW')} OR ${human('OLD')})` : human(row)]
          : []),
      ];
      return `CREATE TRIGGER cabinet_live_${table}_${action.toLowerCase()} AFTER ${action}${update ? ' OF ' + columns!.join(',') : ''} ON ${table}
      ${checks.length ? 'WHEN ' + checks.join(' AND ') : ''} BEGIN
      UPDATE cabinet_live_versions SET ${fields.map((field) => field + '=' + field + '+1').join(',')} WHERE chat_id=${chat};
    END;`;
    })
    .join('\n');
}
export const cabinetLive = {
  version: 95,
  name: 'cabinet-live',
  sql: `CREATE TABLE cabinet_live_versions (
    chat_id TEXT PRIMARY KEY REFERENCES chat_connections(chat_id) ON DELETE CASCADE,
    journal INTEGER NOT NULL DEFAULT 0, roster INTEGER NOT NULL DEFAULT 0, usage INTEGER NOT NULL DEFAULT 0,
    reports INTEGER NOT NULL DEFAULT 0, media INTEGER NOT NULL DEFAULT 0, diagnostics INTEGER NOT NULL DEFAULT 0, budget INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  INSERT INTO cabinet_live_versions(chat_id) SELECT chat_id FROM chat_connections;
  CREATE TRIGGER cabinet_live_connection AFTER INSERT ON chat_connections BEGIN
    INSERT INTO cabinet_live_versions(chat_id) VALUES(NEW.chat_id);
  END;
  ${sources.map(sourceTriggers).join('\n')}
  `,
} as const;
