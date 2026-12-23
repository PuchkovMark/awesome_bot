export const questionnairePicture = {
 version:133,
 name:'questionnaire-picture',
 sql:`
CREATE TABLE questionnaire_pictures(
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, user_id TEXT NOT NULL,
 attempt TEXT NOT NULL, revision TEXT NOT NULL, changed_at INTEGER NOT NULL,
 image BLOB CHECK(image IS NULL OR length(image) BETWEEN 1 AND 2097152),
 PRIMARY KEY(chat_id,generation,user_id),
 FOREIGN KEY(chat_id,generation,user_id,attempt)
  REFERENCES questionnaire_progress(chat_id,generation,user_id,attempt) ON DELETE CASCADE
) STRICT;
CREATE TABLE questionnaire_picture_choices(
 chat_id TEXT NOT NULL,generation INTEGER NOT NULL,user_id TEXT NOT NULL,
 attempt TEXT NOT NULL, code TEXT NOT NULL, signature TEXT NOT NULL,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at=created_at+900000),
 command TEXT NOT NULL, source_timestamp INTEGER NOT NULL, photo_ref TEXT,
 drawing_id INTEGER REFERENCES drawing_archive(id) ON DELETE CASCADE,
 PRIMARY KEY(chat_id,generation,user_id),
 CHECK(drawing_id IS NULL OR photo_ref IS NULL),
 FOREIGN KEY(chat_id,generation,user_id,attempt)
  REFERENCES questionnaire_progress(chat_id,generation,user_id,attempt) ON DELETE CASCADE
) STRICT;
CREATE INDEX questionnaire_picture_expiry ON questionnaire_picture_choices(expires_at);
` + [
 ['off','INSERT ON personal_profile_choices','1'],
 ['delete','UPDATE OF confirmed_at ON personal_deletions','NEW.confirmed_at IS NOT NULL'],
 ['purge','UPDATE OF purged_at ON participant_departures','NEW.purged_at IS NOT NULL']
].map(([name,action,condition])=>`
CREATE TRIGGER questionnaire_picture_${name} AFTER ${action} WHEN ${condition} BEGIN
 DELETE FROM questionnaire_pictures WHERE chat_id=NEW.chat_id AND generation=NEW.generation AND user_id=NEW.user_id;
 DELETE FROM questionnaire_picture_choices WHERE chat_id=NEW.chat_id AND generation=NEW.generation AND user_id=NEW.user_id;
END;
`).join('\n')
} as const;
