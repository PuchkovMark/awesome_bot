// В SQLite каждая каскадная связь с журналом запускает отдельный поиск даже
// для реплик без зависимостей. Редкие ссылки группируем под одним ключом.
// Сами сообщения, задания и потоковые индексы остаются на своих местах.
function relink(table: string, columns: string[], definition: string, objects = '') {
  // Только конечные таблицы схемы 119. Восстанавливаем прежние триггеры
  // после копирования, чтобы не повторить действия уже обработанных событий.
  const link = `INSERT INTO message_references(id,chat_id)
    SELECT id,chat_id FROM messages
    WHERE id IN (${columns.map((c) => 'NEW.' + c).join(',')})
      AND NOT EXISTS (SELECT 1 FROM message_references r WHERE r.id=messages.id);`;
  return `
    CREATE TEMP TABLE saved_references AS SELECT * FROM ${table};
    DROP TABLE ${table};
    ${definition}
    CREATE TRIGGER link_${table}_insert AFTER INSERT ON ${table} BEGIN ${link} END;
    CREATE TRIGGER link_${table}_update AFTER UPDATE OF ${columns.join(',')} ON ${table} BEGIN ${link} END;
    INSERT INTO ${table} SELECT * FROM saved_references;
    DROP TABLE temp.saved_references;
    ${objects}
  `;
}

// Снимок определений не зависит от содержимого открываемой базы.
export const messageReferences = {
  version: 120,
  name: 'message-references',
  sql: [
    `CREATE TABLE message_references(
       id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, UNIQUE(id,chat_id),
       FOREIGN KEY(id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE
     ) STRICT;
     CREATE INDEX queue_initiative_reference ON queue_jobs(initiative_evidence)
       WHERE initiative_evidence IS NOT NULL;`,
    relink(
      'pin_requests',
      ['previous_id', 'target_id', 'question_id', 'prompt_id'],
      `CREATE TABLE pin_requests(
  prompt_id INTEGER PRIMARY KEY, question_id INTEGER NOT NULL UNIQUE,
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  control_revision INTEGER NOT NULL, connection_revision INTEGER NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('pin','unpin')),
  target_id INTEGER NOT NULL, target_hash TEXT NOT NULL,
  previous_id INTEGER, previous_hash TEXT,
  buttons INTEGER NOT NULL CHECK(buttons IN (0,1)), expires_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','confirming','confirmed','declined','rejected','unknown')),
  actor TEXT, next_check INTEGER,
  FOREIGN KEY(prompt_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(question_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(target_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(previous_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE,
  CHECK((previous_id IS NULL)=(previous_hash IS NULL))
) STRICT;`,
      `CREATE INDEX pins_pending ON pin_requests(chat_id,generation,state,next_check);`,
    ),
    relink(
      'reply_actions',
      ['source_id', 'target_id', 'question_id'],
      `CREATE TABLE reply_actions(
  action_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  question_id INTEGER NOT NULL UNIQUE, target_id INTEGER NOT NULL, source_id INTEGER,
  operation TEXT NOT NULL CHECK(operation IN ('react','remove','sticker','edit','card','map','choice','attachments','pin_confirmation')),
  state TEXT NOT NULL CHECK(state IN ('pending','confirmed','rejected','unknown')),
  version INTEGER, receipt TEXT, arguments TEXT, next_check INTEGER,
  FOREIGN KEY(question_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(target_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(source_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE,
  CHECK((state IN ('pending','unknown'))=(arguments IS NOT NULL))
) STRICT;`,
      `CREATE UNIQUE INDEX reply_action_pending ON reply_actions(chat_id,generation,target_id)
  WHERE state IN ('pending','unknown') AND operation IN ('edit','react','remove');
CREATE INDEX reply_action_checks ON reply_actions(chat_id,generation,next_check)
  WHERE state IN ('pending','unknown');
CREATE INDEX reply_action_target ON reply_actions(chat_id,generation,target_id,operation);`,
    ),
    relink(
      'document_prompts',
      ['consumed_by', 'source_id', 'request_id', 'prompt_id'],
      `CREATE TABLE document_prompts (
 prompt_id INTEGER PRIMARY KEY REFERENCES message_references(id) ON DELETE CASCADE,
 request_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
 source_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
 consumed_by INTEGER REFERENCES message_references(id) ON DELETE CASCADE,
 chat_id TEXT NOT NULL,
 generation INTEGER NOT NULL,
 choice TEXT NOT NULL CHECK(json_valid(choice)),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX document_prompts_scope ON document_prompts(chat_id,generation);`,
    ),
    relink(
      'recap_clarifications',
      ['source_id', 'root_id', 'message_id'],
      `CREATE TABLE recap_clarifications (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, receipt TEXT NOT NULL, user_id TEXT NOT NULL,
  message_id INTEGER NOT NULL UNIQUE REFERENCES message_references(id) ON DELETE CASCADE,
  root_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
  known_from INTEGER, known_to INTEGER, calendar TEXT CHECK(calendar IS NULL OR json_valid(calendar)), timezone TEXT,
  PRIMARY KEY(chat_id,generation,receipt),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
    ),
    relink(
      'questionnaire_editor_prompts',
      ['proposal_source_id', 'editor_message_id', 'message_id'],
      `CREATE TABLE questionnaire_editor_prompts (
  chat_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  receipt TEXT NOT NULL,
  message_id INTEGER NOT NULL UNIQUE REFERENCES message_references(id) ON DELETE CASCADE,
  actor_id TEXT,
  shown_revision INTEGER CHECK(shown_revision BETWEEN 0 AND 9007199254740991), proposal TEXT, editor_message_id INTEGER REFERENCES message_references(id) ON DELETE CASCADE, proposal_source_id INTEGER REFERENCES message_references(id) ON DELETE CASCADE,
  CHECK((actor_id IS NULL AND shown_revision IS NULL) OR (actor_id IS NOT NULL AND shown_revision IS NOT NULL)),
  PRIMARY KEY(chat_id,generation,receipt),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE TRIGGER close_questionnaire_proposal AFTER UPDATE OF actor_id ON questionnaire_editor_prompts
WHEN NEW.actor_id IS NULL AND NEW.proposal IS NOT NULL BEGIN
  UPDATE questionnaire_editor_prompts SET proposal=NULL WHERE message_id=NEW.message_id;
END;`,
    ),
    relink(
      'chat_poll_votes',
      ['input_id'],
      `CREATE TABLE chat_poll_votes (
  poll INTEGER NOT NULL REFERENCES chat_polls(question_id) ON DELETE CASCADE,
  voter TEXT NOT NULL, option INTEGER NOT NULL CHECK(option BETWEEN 1 AND 9),
  sequence INTEGER NOT NULL, input_id INTEGER REFERENCES message_references(id) ON DELETE CASCADE,
  PRIMARY KEY(poll,voter)
) STRICT;`,
      `CREATE TRIGGER poll_vote_remove AFTER DELETE ON chat_poll_votes BEGIN
  UPDATE chat_polls SET revision=revision+1 WHERE state='open' AND question_id=OLD.poll;
END;`,
    ),
    relink(
      'private_note_sources',
      ['message_id'],
      `CREATE TABLE private_note_sources (
  note_id INTEGER NOT NULL REFERENCES private_context_notes(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
  PRIMARY KEY(message_id,note_id)
) STRICT;`,
      `CREATE INDEX private_note_dependencies ON private_note_sources(note_id,message_id);
CREATE TRIGGER private_note_expired AFTER DELETE ON private_note_sources BEGIN
 DELETE FROM private_context_notes WHERE id=OLD.note_id;
END;`,
    ),
    relink(
      'reply_cards',
      ['answer_id'],
      `CREATE TABLE reply_cards(
  answer_id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  buttons INTEGER NOT NULL CHECK(buttons IN (0,1)), expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1)),
  digest TEXT NOT NULL,
  FOREIGN KEY(answer_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX reply_cards_scope ON reply_cards(chat_id,generation,expires_at);`,
    ),
    relink(
      'ordinary_replies',
      ['response_id'],
      `CREATE TABLE ordinary_replies(
  response_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL, author TEXT NOT NULL,
  parent TEXT, version INTEGER NOT NULL, digest TEXT NOT NULL,
  FOREIGN KEY(response_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
    ),
    relink(
      'web_answer_sources',
      ['question_id', 'answer_id'],
      `CREATE TABLE web_answer_sources (
 answer_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
 question_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 url TEXT NOT NULL,
 PRIMARY KEY(answer_id,url),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX web_answer_sources_question ON web_answer_sources(question_id);
CREATE TRIGGER web_product_source_delete AFTER DELETE ON web_answer_sources BEGIN
  DELETE FROM web_product_lists WHERE question_id=OLD.question_id;
END;`,
    ),
    relink(
      'tool_answer_subjects',
      ['answer_id'],
      `CREATE TABLE tool_answer_subjects(
    answer_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL, PRIMARY KEY(user_id,answer_id)
  ) STRICT;`,
    ),
    relink(
      'personal_answer_sources',
      ['source_id', 'answer_id'],
      `CREATE TABLE personal_answer_sources (
  answer_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
  PRIMARY KEY(source_id,answer_id)
) STRICT;`,
      `CREATE INDEX personal_answer_sources_answer ON personal_answer_sources(answer_id);
CREATE TRIGGER web_source_dependency_delete BEFORE DELETE ON personal_answer_sources BEGIN
 DELETE FROM web_answer_sources WHERE answer_id=OLD.answer_id;
END;
CREATE TRIGGER research_dependency_delete BEFORE DELETE ON personal_answer_sources BEGIN
  UPDATE search_research_requests SET provider_id=NULL,answer_id=NULL WHERE answer_id=OLD.answer_id;
END;
CREATE TRIGGER shown_dependent BEFORE DELETE ON personal_answer_sources BEGIN
 DELETE FROM shown_selections WHERE answer_id=OLD.answer_id;
END;`,
    ),
    relink(
      'chat_passport_prompts',
      ['message_id'],
      `CREATE TABLE chat_passport_prompts (
  chat_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  receipt TEXT NOT NULL,
  message_id INTEGER NOT NULL UNIQUE REFERENCES message_references(id) ON DELETE CASCADE,
  section TEXT NOT NULL CHECK(section IN ('topic','rules','traditions','glossary','events')),
  actor_id TEXT,
  action TEXT CHECK(action IN ('edit','clear')),
  revision INTEGER CHECK(revision BETWEEN 0 AND 9007199254740991),
  expires_at INTEGER CHECK(expires_at BETWEEN 0 AND 9007199254740991),
  CHECK((actor_id IS NULL AND action IS NULL AND revision IS NULL AND expires_at IS NULL)
     OR (actor_id IS NOT NULL AND action IS NOT NULL AND revision IS NOT NULL AND expires_at IS NOT NULL)),
  PRIMARY KEY(chat_id,generation,receipt),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX chat_passport_prompt_expiry ON chat_passport_prompts(expires_at) WHERE expires_at IS NOT NULL;`,
    ),
    relink(
      'questionnaire_invitation_parts',
      ['message_id'],
      `CREATE TABLE questionnaire_invitation_parts (
  window_id INTEGER NOT NULL REFERENCES greeting_windows(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK(stage IN ('warning','questions')),
  send_id INTEGER NOT NULL UNIQUE CHECK(send_id BETWEEN 1 AND 2147483647),
  text_hash TEXT NOT NULL,
  recipient_count INTEGER NOT NULL CHECK(recipient_count>0),
  state TEXT NOT NULL CHECK(state IN ('sending','delivered','failed','unknown')),
  started_at INTEGER NOT NULL,
  receipt INTEGER CHECK(receipt>0),
  confirmed_at INTEGER,
  next_check_at INTEGER,
  message_id INTEGER REFERENCES message_references(id) ON DELETE SET NULL,
  CHECK((state='delivered')=(confirmed_at IS NOT NULL)),
  PRIMARY KEY(window_id,stage)
) STRICT;`,
      `CREATE INDEX questionnaire_invitation_receipt ON questionnaire_invitation_parts(receipt) WHERE receipt IS NOT NULL;
CREATE INDEX questionnaire_invitation_confirmations ON questionnaire_invitation_parts(next_check_at) WHERE state='unknown';`,
    ),
    relink(
      'chat_summary_notices',
      ['message_id'],
      `CREATE TABLE chat_summary_notices (
  message_id INTEGER PRIMARY KEY REFERENCES message_references(id) ON DELETE CASCADE,
  delivered INTEGER NOT NULL DEFAULT 0
) STRICT;`,
    ),
    relink(
      'autonomous_questions',
      ['message_id'],
      `CREATE TABLE autonomous_questions (
  message_id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  eligible_at INTEGER NOT NULL CHECK(eligible_at>=0),
  expires_at INTEGER NOT NULL CHECK(expires_at>eligible_at),
  revision INTEGER NOT NULL CHECK(revision>=0),
  control_revision INTEGER NOT NULL CHECK(control_revision>=0),
  disclosure_version INTEGER,
  FOREIGN KEY(message_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX autonomous_questions_due ON autonomous_questions(eligible_at,message_id);`,
    ),
    relink(
      'autonomous_reply_parts',
      ['message_id'],
      `CREATE TABLE autonomous_reply_parts (
  message_id INTEGER PRIMARY KEY REFERENCES message_references(id) ON DELETE CASCADE,
  reservation_id INTEGER NOT NULL REFERENCES autonomous_quota_reservations(id) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX autonomous_parts_reservation ON autonomous_reply_parts(reservation_id);`,
    ),
    relink(
      'questionnaire_inputs',
      ['message_id'],
      `CREATE TABLE questionnaire_inputs (
  message_id INTEGER PRIMARY KEY REFERENCES message_references(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  attempt TEXT NOT NULL,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE TRIGGER questionnaire_removed_input AFTER DELETE ON questionnaire_inputs
BEGIN
  UPDATE questionnaire_progress SET state='paused',source_id=NULL
    WHERE chat_id=OLD.chat_id AND generation=OLD.generation AND attempt=OLD.attempt
      AND state='processing' AND source_id=OLD.message_id;
END;`,
    ),
    relink(
      'departed_profile_answers',
      ['answer_id'],
      `CREATE TABLE departed_profile_answers (
  chat_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  answer_id INTEGER NOT NULL REFERENCES message_references(id) ON DELETE CASCADE,
  disputed INTEGER NOT NULL CHECK(disputed IN (0,1)),
  retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)),
  PRIMARY KEY(chat_id,generation,user_id,answer_id),
  FOREIGN KEY(chat_id,generation,user_id) REFERENCES participant_departures(chat_id,generation,user_id) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX departed_profile_answers_message ON departed_profile_answers(answer_id);
CREATE TRIGGER recap_source_departed AFTER INSERT ON departed_profile_answers BEGIN
  DELETE FROM recap_recovery_sources WHERE message_id=NEW.answer_id;
END;
CREATE TRIGGER topic_source_departed AFTER INSERT ON departed_profile_answers BEGIN
  DELETE FROM topic_facts WHERE id IN (SELECT fact_id FROM topic_fact_sources WHERE message_id=NEW.answer_id);
END;
CREATE TRIGGER semantic_history_depart AFTER INSERT ON departed_profile_answers BEGIN
 DELETE FROM semantic_history_items WHERE message_id=NEW.answer_id;
END;`,
    ),
    relink(
      'message_photos',
      ['message_id'],
      `CREATE TABLE message_photos (
 message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 photo_references TEXT NOT NULL CHECK(json_valid(photo_references) AND json_type(photo_references)='array'),
 reply_has_photo INTEGER NOT NULL CHECK(reply_has_photo IN (0,1)),
 FOREIGN KEY(message_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX message_photos_connection ON message_photos(chat_id,generation);`,
    ),
    relink(
      'message_documents',
      ['message_id'],
      `CREATE TABLE message_documents (
 message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 document_references TEXT NOT NULL CHECK(json_valid(document_references) AND json_type(document_references)='array'),
 reply_has_document INTEGER NOT NULL CHECK(reply_has_document IN (0,1)), preferred_document TEXT,
 FOREIGN KEY(message_id,chat_id) REFERENCES message_references(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;`,
      `CREATE INDEX message_documents_connection ON message_documents(chat_id,generation);`,
    ),
  ].join('\n'),
} as const;
