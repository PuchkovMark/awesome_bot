import {questionnairePicture} from './133-questionnaire-picture';

// Сохраняем прежние проверки изображения и очистку при отзыве. У картинки
// ровно один источник, который автоматически удаляет её при удалении анкеты.
const pictureTables = questionnairePicture.sql.replaceAll(
 'attempt TEXT NOT NULL,',
 'attempt TEXT, submitted_fact INTEGER REFERENCES submitted_questionnaire_fields(fact_id) ON DELETE CASCADE,',
).replaceAll('PRIMARY KEY(chat_id,generation,user_id),',
 'PRIMARY KEY(chat_id,generation,user_id), CHECK((attempt IS NULL)<>(submitted_fact IS NULL)),');
export const submittedQuestionnairePicture = {
 version:142,name:'submitted-questionnaire-picture',
 sql:`
 DROP TRIGGER questionnaire_picture_off;
 DROP TRIGGER questionnaire_picture_delete;
 DROP TRIGGER questionnaire_picture_purge;
 DROP INDEX questionnaire_picture_expiry;
 ALTER TABLE questionnaire_picture_choices RENAME TO previous_picture_choices;
 ALTER TABLE questionnaire_pictures RENAME TO previous_questionnaire_pictures;
 ${pictureTables}
 INSERT INTO questionnaire_pictures(chat_id,generation,user_id,attempt,revision,changed_at,image)
 SELECT chat_id,generation,user_id,attempt,revision,changed_at,image FROM previous_questionnaire_pictures;
 DROP TABLE previous_questionnaire_pictures;
 INSERT INTO questionnaire_picture_choices(chat_id,generation,user_id,attempt,code,signature,created_at,expires_at,command,source_timestamp,photo_ref,drawing_id)
 SELECT * FROM previous_picture_choices;
 DROP TABLE previous_picture_choices;
 `+['insert','update','delete'].map(event=>`
 CREATE TRIGGER member_event_live_questionnaire_pictures_${event} AFTER ${event} ON questionnaire_pictures BEGIN
 UPDATE cabinet_live_versions SET roster=roster+1 WHERE chat_id=${event==='delete'?'OLD':'NEW'}.chat_id;
 END;`).join('')
} as const;
