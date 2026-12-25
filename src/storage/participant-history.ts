// Сверяем только исходные сообщения людей из действующего подключения.
// Подтверждение для счётчика не возвращает переписку в контекст модели.
// Вторая ветка содержит только доступные сообщения текущего журнала,
// которые требуют отдельного подтверждения именно для счётчика.
export const historicalParticipants = `FROM (
 SELECT id,chat_id,generation,platform_message_id,user_id,timestamp,role,sender_bot
 FROM recap_recovery_candidates WHERE chat_id=@chatId AND generation=@generation
 UNION ALL
 SELECT p.id,p.chat_id,x.generation,p.platform_message_id,p.user_id,p.timestamp,p.role,p.sender_bot
 FROM recap_source_exclusions x JOIN personal_visible_messages p ON p.id=x.message_id
 WHERE x.chat_id=@chatId AND x.generation=@generation AND p.purpose='conversation'
) m
 JOIN chats s ON s.chat_id=m.chat_id
 JOIN participant_activity_collection c ON c.chat_id=m.chat_id AND c.generation=m.generation
 WHERE m.chat_id=@chatId AND m.generation=@generation AND m.role='user' AND m.sender_bot=0
 AND m.id>@cleared AND m.timestamp>@expired AND m.timestamp>=s.created_at
 AND (c.journal_cleared_at IS NULL OR m.timestamp>c.journal_cleared_at)
 AND NOT EXISTS(SELECT 1 FROM recap_recovery_sources r WHERE r.message_id=m.id AND r.outcome IN ('deleted','mismatch'))
 AND NOT EXISTS(SELECT 1 FROM personal_deletions d WHERE d.chat_id=m.chat_id AND d.generation=m.generation
   AND d.user_id=m.user_id AND d.confirmed_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM participant_departures d WHERE d.chat_id=m.chat_id AND d.generation=m.generation
   AND d.user_id=m.user_id AND d.purged_at>=m.timestamp)`;

export const activityMessages = `activity_messages AS MATERIALIZED (
 SELECT m.id,m.user_id,m.timestamp,m.author_name FROM personal_visible_messages m
 WHERE m.chat_id=@chatId AND m.role='user' AND m.sender_bot=0 AND m.purpose='conversation'
 AND m.id>@cleared AND m.timestamp>@expired AND m.timestamp<=@through
 AND NOT EXISTS(SELECT 1 FROM recap_source_exclusions x WHERE x.message_id=m.id)
 AND NOT EXISTS(SELECT 1 FROM participant_departures d WHERE d.chat_id=m.chat_id AND d.generation=@generation
   AND d.user_id=m.user_id AND d.purged_at>=m.timestamp)
 AND NOT EXISTS(SELECT 1 FROM personal_deletions d WHERE d.chat_id=m.chat_id AND d.generation=@generation
   AND d.user_id=m.user_id AND d.confirmed_at>=m.timestamp)
 UNION ALL SELECT m.id,m.user_id,m.timestamp,NULL ${historicalParticipants}
 AND m.timestamp<=@through AND m.id IN (SELECT r.message_id FROM participant_history_receipts r
 LEFT JOIN connection_source_boundaries b USING(chat_id,generation)
 WHERE r.chat_id=@chatId AND r.generation=@generation AND r.boundary_revision=coalesce(b.revision,0)))`;

// Старые задания сохраняют решение маршрутизатора. Сам текст или факт ответа такого доказательства не дают.
export const priorJobs = `prior_jobs AS MATERIALIZED (
 SELECT j.id AS job,j.message_id,m.user_id,j.received_at AS at FROM queue_jobs j
 JOIN activity_messages m ON m.id=j.message_id JOIN participant_activity_collection c USING(chat_id,generation)
 WHERE j.chat_id=@chatId AND j.generation=@generation AND j.received_at<c.started_at
 AND NOT EXISTS (SELECT 1 FROM recap_source_exclusions x WHERE x.message_id=m.id)
 AND j.route_group=1 AND j.route_kind IN ('mention','reply','name')
 AND j.initiative_cause IS NULL AND j.group_reply_assessment IS NOT 'initiative')`;

export const reportRequests = `report_requests AS (
 SELECT message_id,user_id,at FROM participant_requests WHERE chat_id=@chatId AND generation=@generation
 UNION ALL SELECT j.message_id,j.user_id,j.at FROM prior_jobs j WHERE NOT EXISTS(
 SELECT 1 FROM participant_requests r WHERE r.chat_id=@chatId AND r.generation=@generation AND r.message_id=j.message_id))`;

// Материализация даёт SQLite индексируемый номер вместо перебора заданий для каждой попытки.
// CAST сам по себе не проверяет префикс очереди и двоеточие после номера.
export const priorModelAttempts = `unassigned_attempts AS MATERIALIZED (
 SELECT CAST(substr(attempt_key,5) AS INTEGER) AS job,attempt_key,admitted_at,input_tokens,output_tokens
 FROM chat_metrics_attempts WHERE chat_id=@chatId AND generation=@generation
 AND participant_id IS NULL AND series IN ('main','subagent')),
 prior_model_attempts AS (
 SELECT j.user_id,a.attempt_key,a.admitted_at,a.input_tokens,a.output_tokens FROM unassigned_attempts a
 JOIN prior_jobs j ON j.job=a.job AND instr(a.attempt_key,'job:'||j.job||':')=1)`;

export const priorTokens = `${priorModelAttempts},prior_tokens AS (
 SELECT user_id,admitted_at AS at,input_tokens,output_tokens,'model' AS source FROM prior_model_attempts
 UNION ALL SELECT j.user_id,g.at,g.input_tokens,g.output_tokens,'generator' FROM chat_generator_tokens g
 JOIN prior_jobs j ON j.job=g.job WHERE g.chat_id=@chatId AND g.generation=@generation AND g.participant_id IS NULL)`;

// Пропуск в нумерации VK без известного исходника не входит ни в одну категорию.
export const pendingHistory = `SELECT m.id,m.timestamp,m.user_id AS user,m.platform_message_id AS cmid,
 (SELECT reason FROM participant_history_missing x WHERE x.message_id=m.id AND x.chat_id=@chatId
    AND x.generation=@generation AND x.boundary_revision=@revision) AS reason
 ${historicalParticipants}
 AND NOT EXISTS(SELECT 1 FROM participant_history_receipts r WHERE r.message_id=m.id
 AND r.chat_id=@chatId AND r.generation=@generation AND r.boundary_revision=@revision)`;
