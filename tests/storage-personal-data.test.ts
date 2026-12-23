import Database from 'better-sqlite3';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { reconcileStagedPersonalData } from '../src/storage/personal-data-restore';
import { expect, test, vi } from 'vitest';
import { greetingStore } from '../src/storage/greeting-store';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { personalDataStore } from '../src/storage/personal-data-store';
import { disclosureStore } from '../src/storage/chat-disclosure-store';
import { storageFixture } from './helpers/storage-fixture';
import { participantFixture } from './helpers/participant-fixture';
import {
  noteParticipantMessage,
  participantRegistryStore,
} from '../src/storage/participant-registry';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';

test('допуск к профилю зависит от подтверждённой версии, области и отказа', async () => {
  const f = storageFixture();
  let storage = await openStorage(f.path);
  try {
    const scope = scopeFor(storage, 'vk:first'),
      other = scopeFor(storage, 'vk:other');
    const notices = disclosureStore(storage),
      privacy = personalDataStore(storage);
    const input = {
      provider: 'test',
      dataPolicy: 'local',
      storagePolicy: 'journal',
      detailsText: 'test',
      detailsUrl: 'https://example.test/',
      ownerContact: 'test',
      change: 'material' as const,
    };
    function deliver(version: number, kind: 'introduction' | 'update', at: number) {
      const row = notices.ensure(scope, kind, version);
      const claim = notices.claim(scope, row.id, 'текст', at)!;
      expect(notices.finish(scope, claim, 'delivered', at, null, String(at))).toBe(true);
    }
    deliver(notices.register(input, 1), 'introduction', 2);
    expect(privacy.profileAllowed(scope, 'vk:1', 3)).toBe(false);
    const v = notices.register({ ...input, profileNotice: 'Синтетическое уведомление' }, 4);
    expect(privacy.profileAllowed(scope, 'vk:1', 5)).toBe(false);
    deliver(v, 'update', 6);
    expect(privacy.profileAllowed(scope, 'vk:1', 6)).toBe(false);
    expect(privacy.profileAllowed(other, 'vk:1', 7)).toBe(false);
    privacy.withProfileAdmission(scope, 'vk:1', 7, (db) => {
      const seed = participantFixture(db);
      seed.chat(scope.chatId);
      seed.participant(scope.chatId, 'vk:1');
      seed.profile(scope.chatId, 'vk:1');
      seed.fact(scope.chatId, 'vk:1');
    });
    const until = privacy.disable(scope, 'vk:1', 10);
    expect(privacy.disable(scope, 'vk:1', 15)).toBe(until);
    expect(privacy.withProfileAdmission(scope, 'vk:1', 7, () => true)).toBeUndefined();
    expect(privacy.profileAllowed(scope, 'vk:2', 7)).toBe(true);
    await storage.close();
    storage = await openStorage(f.path);
    const fresh = personalDataStore(storage);
    expect(fresh.purgeExpired(until - 1)).toBe(0);
    expect(fresh.purgeExpired(until)).toBe(1);
    expect(fresh.purgeExpired(until)).toBe(0);
    expect(fresh.profileAllowed(scopeFor(storage, 'vk:first'), 'vk:1', until)).toBe(false);
  } finally {
    await storage.close();
    f.cleanup();
  }
});

test('удаление скрывает источники сразу, сохраняет независимый ответ и защищённое назначение', async () => {
  const f = storageFixture();
  let storage = await openStorage(f.path);
  const at = Date.now(),
    chat = 'vk:2000000010',
    user = 'vk:10';
  try {
    const scope = scopeFor(storage, chat),
      other = scopeFor(storage, 'vk:2000000011');
    for (const area of [scope, other]) {
      await storage.chats.create(area, { createdAt: 0, enabled: true, responseMode: 'normal' });
      await storage.messages.append(area, {
        chatId: area.chatId,
        userId: user,
        messageId: '10',
        text: 'закрытый факт',
        authorName: 'Имя',
        role: 'user',
        timestamp: at,
        attachmentCount: 1,
        photoReferences: ['10:51'],
      });
    }
    const saved = await storage.messages.append(scope, {
      chatId: chat,
      userId: 'vk:11',
      messageId: '11',
      text: 'независимый ответ',
      replyToMessageId: '10',
      role: 'user',
      authorName: 'Другой',
      timestamp: at,
    });
    await storage.authorization.transaction(scope, (tx) =>
      tx.grant({ userId: user, basis: 'creator', grantedAt: at, grantedBy: null }),
    );
    const privacy = personalDataStore(storage);
    expect(privacy.export(scope, user, at).messages).toHaveLength(1);
    const summaries = chatSummaryStore(storage);
    const period = { from: at, to: at + 1, timezone: 'UTC' };
    const ids = summaries.ids(scope, period, saved.id);
    const claim = summaries.claim(scope, period, 'day', ids, [], at);
    if (claim?.kind !== 'owned') throw Error('Не получен диапазон');
    summaries.finish(scope, claim.id, claim.token, 'Закрытый факт');
    const backup = new Database(f.path);
    try {
      await backup.backup(f.path + '.staged');
    } finally {
      backup.close();
    }
    const expired = privacy.requestDeletion(scope, user, 'a', at);
    expect(privacy.confirmDeletion(scope, user, expired.code, at + 900000)).toBe(false);
    const request = privacy.requestDeletion(scope, user, 'b', at);
    expect(privacy.confirmDeletion(other, user, request.code, at)).toBe(false);
    expect(privacy.confirmDeletion(scope, 'vk:11', request.code, at)).toBe(false);
    expect(privacy.confirmDeletion(scope, user, request.code, at + 899999)).toBe(true);
    const photos = new Database(f.path, { readonly: true });
    try {
      expect(photos.prepare('SELECT chat_id,photo_references FROM message_photos').all()).toEqual([
        { chat_id: other.chatId, photo_references: '["10:51"]' },
      ]);
    } finally {
      photos.close();
    }
    expect(privacy.confirmDeletion(scope, user, request.code, at + 899999)).toBe(false);
    expect(summaries.current(scope, [claim.id])).toBe(false);
    expect(await storage.contextMessages.search(scope, 'закрытый', 5, 128)).toEqual([]);
    expect(await storage.messages.get(scope, saved.id)).not.toHaveProperty('replyToMessageId');
    expect(() => privacy.export(scope, user, at + 900000)).toThrow();
    expect(privacy.status(scope, user, at + 900000)).toContain('защищённых прав');
    await storage.close();
    storage = await openStorage(f.path);
    const reopened = personalDataStore(storage);
    expect(reopened.cleanup(at + 900000)).toBe(1);
    expect(await storage.messages.list(scopeFor(storage, chat), { limit: 10 })).toMatchObject([
      { text: 'независимый ответ' },
    ]);
    const staged = new Database(f.path + '.staged'),
      newer = new Database(f.path, { readonly: true });
    try {
      expect(
        staged
          .prepare(
            'SELECT count(*) AS n FROM personal_visible_messages WHERE chat_id=? AND user_id=?',
          )
          .get(chat, user),
      ).toEqual({ n: 1 });
      expect(staged.prepare('SELECT count(*) FROM chat_summaries').pluck().get()).toBe(1);
      reconcileStagedPersonalData(staged, newer, at + 900000);
      expect(staged.prepare('SELECT count(*) FROM chat_summaries').pluck().get()).toBe(0);
      expect(
        staged
          .prepare(
            'SELECT count(*) AS n FROM personal_visible_messages WHERE chat_id=? AND user_id=?',
          )
          .get(chat, user),
      ).toEqual({ n: 0 });
      expect(
        staged
          .prepare(
            'SELECT count(*) AS n FROM personal_visible_messages WHERE chat_id=? AND user_id=?',
          )
          .get(other.chatId, user),
      ).toEqual({ n: 1 });
    } finally {
      staged.close();
      newer.close();
    }
    const current = scopeFor(storage, chat);
    expect(reopened.status(current, user, at + 900000)).toContain('проверена');
    expect(reopened.reportMessage(current, user, '11', 17)).toBe(true);
    expect(reopened.disputed(current)).toEqual([{ messageId: '11' }]);
    expect(reopened.status(current, user, at + 899999 + 86400000)).toContain('Истёк срок');
    expect(await storage.messages.list(current, { limit: 10 })).toEqual([]);
    expect(reopened.resolveDisputed(current, '11', 'keep')).toBe(true);
    reopened.cleanup(at + 899999 + 86400000);
    expect(reopened.status(current, user, at + 899999 + 86400000)).toContain('проверена');
    expect(
      await storage.contextMessages.search(scopeFor(storage, other.chatId), 'закрытый', 5, 128),
    ).toHaveLength(1);
  } finally {
    await storage.close();
    f.cleanup();
  }
});

test('удаление аудита оставляет действующий запрет; владелец может снять его после перезапуска', async () => {
  const f = storageFixture();
  let s = await openStorage(f.path);
  const chat = 'vk:2000000071',
    user = 'vk:126';
  try {
    const scope = scopeFor(s, chat);
    await s.chats.create(scope, { createdAt: 0, enabled: true, responseMode: 'normal' });
    await s.messages.append(scope, {
      chatId: chat,
      userId: user,
      messageId: 'a',
      authorName: 'X',
      text: 'факт',
      role: 'user',
      timestamp: 1,
    });
    await s.authorization.transaction(scope, (tx) =>
      tx.revoke({
        userId: user,
        revokedBy: 'vk:1',
        revokedAt: 1,
        bases: ['inviter'],
        reason: 'закрытая причина',
      }),
    );
    const privacy = personalDataStore(s),
      req = privacy.requestDeletion(scope, user, 'request', 2);
    expect(privacy.confirmDeletion(scope, user, req.code, 3)).toBe(true);
    expect(privacy.status(scope, user, 3)).toContain('запрет');
    await s.close();
    s = await openStorage(f.path);
    await s.authorization.transaction(scopeFor(s, chat), (tx) => {
      expect(tx.isRevoked(user)).toBe(true);
      expect(tx.audit(user)).toBeNull();
      tx.restore(user);
      expect(tx.isRevoked(user)).toBe(false);
    });
  } finally {
    await s.close();
    f.cleanup();
  }
});

test('перечень источников F5.8 охватывает таблицы действующей схемы', async () => {
  const db = new Database(':memory:');
  try {
    const { migrate } = await import('../src/storage/migrate');
    migrate(db);
    const categories = {
      cabinet:
        'cabinet_control_requests cabinet_control_versions cabinet_pins cabinet_polls cabinet_topic_targets',
      moderation: 'chat_restrictions moderation_confirmations restriction_attempts mute_warnings',
      quotaExceptions: 'document_quota_exceptions',
      authorWork: 'author_work_checks author_work_links author_work_pauses',
      memberEvents: 'member_events member_events_start',
      submittedForms: 'submitted_questionnaire_fields',
      questionnaireEvidence: 'questionnaire_answer_evidence questionnaire_show_receipts',
      questionnairePictures: 'questionnaire_pictures questionnaire_picture_choices',
      drawings: 'drawing_archive drawing_publications drawing_archive_gaps',
      participantChecks: 'participant_history_rechecks participant_history_missing',
      usageDetails: 'model_cost_details token_work_reports token_work_intervals summary_wait',
      personal:
        'participant_movements participant_requests chat_participants participant_profiles profile_facts chat_author_labels messages request_quota_admissions chat_control_commands history_clear_requests personal_profile_choices personal_exports address_preferences greeting_candidates greeting_members profile_command_lists profile_command_positions profile_command_parts chat_passport_prompts recap_clarifications questionnaire_editor_prompts questionnaire_progress questionnaire_presentations questionnaire_management_prompts',
      dependent:
        'participant_history_receipts reminder_destinations shown_selections group_reminders group_reminder_inputs conversation_topics topic_messages topic_facts topic_fact_sources recap_source_exclusions recap_recovery_sources message_references message_photos message_documents document_requests document_request_files document_request_notes document_prompts image_generation_requests pending_web_photos web_answer_sources web_product_lists search_research_requests web_photo_publications message_voice_recordings speech_jobs messages_fts messages_fts_config messages_fts_data messages_fts_docsize messages_fts_idx personal_answer_sources tool_answer_subjects departed_profile_answers greeting_windows queue_jobs response_traces tool_activity mention_flood_inputs autonomous_questions autonomous_reply_parts group_reply_assessments group_choices routing_diagnostics questionnaire_inputs questionnaire_invitation_parts questionnaire_answer_facts profile_update_waiting chat_summaries chat_summary_sources chat_summary_parts recap_continuations semantic_history_items semantic_history_state recap_requests recap_request_notes recap_request_parts chat_summary_notices',
      authority:
        'paused_reset_requests admin_presence admin_observations admin_recovery_operations bot_admin_grants unverified_admin_grants bot_admin_revocations bot_admin_revocation_audit personal_retained_denials',
      privateConversations:
        'private_context_heads private_contexts private_context_messages private_context_reminders private_context_confirmations private_context_notes private_note_sources private_context_reads',
      ongoingWork:
        'task_choices long_task_edits long_tasks long_task_sections long_task_sources delegation_operations product_conditions persona_wordings',
      privateReminders:
        'reminder_list_disclosures personal_reminders personal_reminder_prompts personal_reminder_parts personal_reminder_inputs personal_reminder_timezones',
      conversationActions:
        'message_attachments chat_polls chat_poll_votes chat_poll_events pin_requests ordinary_replies reply_actions reply_cards',
      erasureAndReplay:
        'vk_private_links vk_private_routes vk_private_deliveries vk_owner_routes vk_owner_parts cabinet_resets owner_command_requests topic_inputs poll_command_receipts questionnaire_removals personal_deletions personal_dispute_cases personal_dispute_reports personal_hidden_messages history_deleted_inputs participant_departures participant_events profile_command_events profile_fact_rejections profile_inference_rejections profile_update_runs',
      sharedSettingsAndUsage:
        'tool_activity_start search_research_charges search_research_unverified cabinet_live_versions participant_activity_collection participant_activity_gaps participant_observer_clock poll_checkpoints connection_poll_gaps recap_recovery_days chats chat_connections connection_source_boundaries connection_observations lifecycle_clock chat_generator_tokens chat_token_collection chat_operation_collection chat_operation_buckets chat_media_assets chat_image_limit_notices chat_token_budgets token_budget_attempts speech_usage recap_usage image_generation_attempts document_processing_quota response_rate_clock response_rate_publications mention_flood_state history_retention_policy history_retention_boundaries autonomous_quota_reservations chat_controls disclosure_versions disclosure_publications connection_membership_signals notice_periods queue_turns queue_lease llm_recovery chat_media_collection chat_media_requests chat_metrics_collection chat_metrics_buckets chat_metrics_job_events chat_metrics_attempts chat_metrics_publications global_content_versions starter_persona_versions local_content_versions chat_content_selections global_prompt_selection bot_admin_controls participant_sync chat_passport_sections questionnaire_revisions questionnaire_default_boundary schema_migrations sqlite_sequence',
    };
    const actual = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
      .pluck()
      .all();
    expect(
      Object.values(categories)
        .flatMap((names) => names.split(' '))
        .sort(),
    ).toEqual(actual);
  } finally {
    db.close();
  }
});

test('сверка, событие и отметка сообщения сохраняют подтверждённое удаление из реестра', async () => {
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, 'vk:2000000411');
    const neighbor = scopeFor(storage, 'vk:2000000412');
    const user = 'vk:15';
    const registry = participantRegistryStore(storage);
    const budget = tokenBudgetStore(storage);
    const privacy = personalDataStore(storage);
    const membership = {
      complete: true,
      people: 2,
      members: [
        { userId: user, role: 'admin' },
        { userId: 'vk:16', role: 'unknown' },
      ],
    } as const;
    for (const group of [scope, neighbor])
      expect(
        budget.finishObservation(group, budget.beginObservation(group, 1), membership, 2),
      ).toBe(true);
    const request = privacy.requestDeletion(scope, user, 'one', 3);
    expect(privacy.confirmDeletion(scope, user, request.code, 4)).toBe(true);
    expect(
      registry.observe(scope, {
        kind: 'membership',
        change: 'joined',
        chatId: scope.chatId,
        subjectId: user,
        actorId: user,
        eventId: 'event',
        timestamp: 5,
      }),
    ).toBe(true);
    lifecycleBackend(storage).transaction(scope, (db) =>
      noteParticipantMessage(db, scope, user, 6),
    );
    expect(registry.read(scope).participants.map((row) => row.userId)).toEqual(['vk:16']);
    expect(budget.finishObservation(scope, budget.beginObservation(scope, 7), membership, 8)).toBe(
      true,
    );
    expect(registry.read(scope).participants.map((row) => row.userId)).toEqual(['vk:16']);
    expect(budget.read(scope, true, 8).people).toBe(2);
    expect(registry.read(neighbor).participants.map((row) => row.userId)).toEqual([user, 'vk:16']);
  } finally {
    await storage.close();
  }
});

test('экспорт, удаление и сверка старой копии учитывают только связанные приветствия', async () => {
  const files = storageFixture();
  const backup = storageFixture();
  const start = Date.UTC(2026, 10, 23, 12);
  const now = vi.spyOn(Date, 'now').mockReturnValue(start);
  const storage = await openStorage(files.path);
  const live = new Database(files.path);
  const user = 'vk:101' as const;
  const other = 'vk:102' as const;
  try {
    const main = scopeFor(storage, 'vk:2000000045');
    const neighbor = scopeFor(storage, 'vk:2000000046');
    const registry = participantRegistryStore(storage);
    for (const scope of [main, neighbor]) {
      await storage.chats.create(scope, {
        enabled: true,
        responseMode: 'normal',
        createdAt: start,
      });
      await storage.authorization.transaction(scope, (tx) => tx.writeGreeting(true, start));
      for (const person of scope === main ? [user, other] : [user])
        registry.observe(
          scope,
          {
            kind: 'membership',
            chatId: scope.chatId,
            subjectId: person,
            actorId: person,
            timestamp: start,
            change: 'joined',
          },
          person,
          true,
        );
    }
    const greeting = greetingStore(storage);
    const due = greeting.due(start + 30_000)!;
    const sendId = greeting.allocate();
    expect(greeting.start(main, due.id, sendId, start + 30_000, 6, () => true)).toBe(true);
    greeting.confirm(
      main,
      due.id,
      sendId,
      {
        messageId: '100',
        userId: 'vk:-314',
        authorName: 'Пенёк',
        timestamp: start + 30_000,
        text: 'Добро пожаловать!',
      },
      [user, other],
    );
    const privacy = personalDataStore(storage);
    const data = privacy.export(main, user, start + 30_001);
    expect(data.serviceRecords.greetingEntries).toEqual([
      { confirmed_at: start, due_at: start + 30_000, state: 'delivered' },
    ]);
    expect(JSON.stringify(data)).not.toContain(other);
    await live.backup(backup.path);
    const request = privacy.requestDeletion(main, user, 'test-delete', start + 30_002);
    expect(privacy.confirmDeletion(main, user, request.code, start + 30_002)).toBe(true);
    const greetingFor = (connection: Database.Database, scope: typeof main) =>
      connection
        .prepare(
          `SELECT w.chat_id FROM greeting_members g JOIN greeting_windows w ON w.id=g.window_id
        WHERE g.user_id=? AND w.chat_id=?`,
        )
        .all(user, scope.chatId);
    expect(greetingFor(live, main)).toEqual([]);
    expect(greetingFor(live, neighbor)).toEqual([{ chat_id: neighbor.chatId }]);
    expect(
      live
        .prepare("SELECT id FROM personal_visible_messages WHERE platform_message_id='100'")
        .get(),
    ).toBeUndefined();
    const staged = new Database(backup.path);
    const readonly = new Database(files.path, { readonly: true });
    try {
      staged.pragma('foreign_keys=ON');
      reconcileStagedPersonalData(staged, readonly, start + 30_003);
      expect(greetingFor(staged, main)).toEqual([]);
      expect(greetingFor(staged, neighbor)).toEqual([{ chat_id: neighbor.chatId }]);
      expect(
        staged
          .prepare("SELECT id FROM personal_visible_messages WHERE platform_message_id='100'")
          .get(),
      ).toBeUndefined();
      expect(staged.pragma('foreign_key_check')).toEqual([]);
    } finally {
      readonly.close();
      staged.close();
    }
  } finally {
    live.close();
    await storage.close();
    files.cleanup();
    backup.cleanup();
    now.mockRestore();
  }
});

test('жалобы из разных личек, откат транзакции и повтор после перезапуска', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  const raw = new Database(files.path);
  const chat = 'vk:2000000010';
  try {
    let scope = scopeFor(storage, chat);
    let privacy = personalDataStore(storage);
    for (const [messageId, userId] of [
      ['1', 'vk:11'],
      ['2', 'vk:12'],
      ['3', 'vk:13'],
    ] as const) {
      await storage.messages.append(scope, {
        chatId: chat,
        messageId,
        userId,
        role: 'user',
        authorName: '',
        text: 'упоминание',
        timestamp: 1,
      });
    }
    const first = privacy.requestDeletion(scope, 'vk:11', 'a', 2);
    const second = privacy.requestDeletion(scope, 'vk:12', 'b', 2);
    expect(privacy.confirmDeletion(scope, 'vk:11', first.code, 3)).toBe(true);
    expect(privacy.confirmDeletion(scope, 'vk:12', second.code, 3)).toBe(true);
    raw.exec(`CREATE TRIGGER fail_report BEFORE INSERT ON personal_hidden_messages
      WHEN NEW.disputed=1 BEGIN SELECT RAISE(ABORT,'rollback'); END`);
    expect(() => privacy.reportMessage(scope, 'vk:11', '3', 8)).toThrow();
    expect(raw.prepare('SELECT * FROM personal_dispute_cases').all()).toEqual([]);
    expect(raw.prepare('SELECT * FROM personal_dispute_reports').all()).toEqual([]);
    expect(privacy.disputed(scope)).toEqual([]);
    raw.exec('DROP TRIGGER fail_report');
    expect(privacy.reportMessage(scope, 'vk:11', '3', 8)).toBe(true);
    expect(privacy.reportMessage(scope, 'vk:12', '3', 8)).toBe(true);
    raw.exec(`CREATE TRIGGER fail_decision BEFORE DELETE ON personal_hidden_messages
      BEGIN SELECT RAISE(ABORT,'rollback'); END`);
    expect(() => privacy.resolveDisputed(scope, '3', 'keep')).toThrow();
    expect(raw.prepare('SELECT state FROM personal_dispute_cases').pluck().all()).toEqual([
      'open',
      'open',
    ]);
    expect(privacy.disputed(scope)).toEqual([{ messageId: '3' }]);
    raw.exec('DROP TRIGGER fail_decision');
    expect(privacy.resolveDisputed(scope, '3', 'keep')).toBe(true);
    expect(raw.prepare('SELECT state FROM personal_dispute_cases').pluck().all()).toEqual([
      'keep',
      'keep',
    ]);
    await storage.close();
    storage = await openStorage(files.path);
    scope = scopeFor(storage, chat);
    privacy = personalDataStore(storage);
    const later = privacy.requestDeletion(scope, 'vk:11', 'again', 5);
    expect(privacy.confirmDeletion(scope, 'vk:11', later.code, 6)).toBe(true);
    privacy.cleanup(7);
    for (const user of ['vk:11', 'vk:12'] as const)
      expect(privacy.reportMessage(scope, user, '3', 8)).toBe(false);
    expect(privacy.status(scope, 'vk:11', 7)).toContain('проверена');
    expect(privacy.disputed(scope)).toEqual([]);
    expect(privacy.reportMessage(scope, 'vk:12', '3', 9)).toBe(true);
    expect(privacy.reportMessage(scope, 'vk:11', '3', 8)).toBe(false);
    expect(privacy.disputed(scope)).toEqual([{ messageId: '3' }]);
    expect(privacy.resolveDisputed(scope, '3', 'erase')).toBe(true);
    expect(privacy.reportMessage(scope, 'vk:11', '3', 10)).toBe(false);
    expect(privacy.cleanup(8)).toBe(1);
    expect(privacy.reportMessage(scope, 'vk:12', '3', 9)).toBe(false);
    expect(
      raw.prepare('SELECT state FROM personal_dispute_cases WHERE code=?').pluck().get(second.code),
    ).toBe('erase');
    expect(raw.pragma('foreign_key_check')).toEqual([]);
  } finally {
    raw.close();
    await storage.close();
    files.cleanup();
  }
});

test('пересчёт спорных ответов учитывает решение по каждой операции и сохраняет безусловное скрытие', async () => {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  try {
    const scope = scopeFor(storage, 'vk:chat');
    const privacy = personalDataStore(storage);
    const ids: number[] = [];
    const authors = ['vk:1', 'vk:2', 'vk:3', 'vk:-5', 'vk:-5'] as const;
    for (const [i, userId] of authors.entries()) {
      const saved = await storage.messages.append(scope, {
        chatId: scope.chatId,
        userId,
        messageId: String(i + 1),
        role: i < 3 ? 'user' : 'assistant',
        text: 'цепочка',
        authorName: '',
        timestamp: i + 1,
      });
      ids.push(saved.id);
    }
    lifecycleBackend(storage).transaction(scope, (db) => {
      privacy.recordAnswerSources(db, scope, '4', [ids[2]!]);
      privacy.recordAnswerSources(db, scope, '5', [ids[3]!]);
    });
    for (const user of ['vk:1', 'vk:2'] as const) {
      const req = privacy.requestDeletion(scope, user, 'delete', 10);
      expect(privacy.confirmDeletion(scope, user, req.code, 10)).toBe(true);
    }
    expect(privacy.reportMessage(scope, 'vk:1', '3', 11)).toBe(true);
    expect(privacy.disputed(scope)).toEqual(['3', '4', '5'].map((messageId) => ({ messageId })));
    for (const messageId of ['4', '5'])
      expect(privacy.resolveDisputed(scope, messageId, 'keep')).toBe(true);
    expect(privacy.reportMessage(scope, 'vk:1', '5', 12)).toBe(true);
    expect(privacy.disputed(scope)).toEqual(['3', '5'].map((messageId) => ({ messageId })));
    expect(privacy.resolveDisputed(scope, '5', 'keep')).toBe(true);
    expect(privacy.reportMessage(scope, 'vk:2', '3', 11)).toBe(true);
    expect(privacy.disputed(scope)).toEqual(['3', '4', '5'].map((messageId) => ({ messageId })));
    const own = privacy.requestDeletion(scope, 'vk:3', 'by-author', 12);
    expect(privacy.confirmDeletion(scope, 'vk:3', own.code, 12)).toBe(true);
    expect(privacy.resolveDisputed(scope, '3', 'keep')).toBe(true);
    expect(await storage.messages.get(scope, ids[2]!)).toBeNull();
    privacy.cleanup(13);
    expect(await storage.messages.get(scope, ids[2]!)).toBeNull();
  } finally {
    await storage.close();
    files.cleanup();
  }
});
