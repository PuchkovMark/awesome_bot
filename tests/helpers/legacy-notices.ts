import type { Database } from 'better-sqlite3';

// Данные выпуска 143. Помощник также запускается отдельно с собранным прежним выпуском.
export function seedLegacyNotices(db: Database): void {
  db.exec(`
    UPDATE lifecycle_clock SET value=3;
    INSERT INTO chats(chat_id,timezone,enabled,created_at,response_mode)
      VALUES ('vk:2000000001','UTC',1,100,'normal'),('vk:2000000002','UTC',1,100,'normal');
    INSERT INTO chat_connections(chat_id,generation,revision,state,established)
      VALUES ('vk:2000000001',1,0,'active',1),('vk:2000000002',2,0,'active',1);
    INSERT INTO disclosure_versions(version,required_version,provider,data_policy,storage_policy,
      details_text,details_url,owner_contact,created_at,profile_notice)
      VALUES (11,11,'test','test','test','test','https://example.invalid','test',101,'test'),
             (12,12,'test','test','test','test','https://example.invalid','test',201,NULL);
    INSERT INTO disclosure_publications(chat_id,generation,version,kind,slot,state,delivered_at,receipt)
      VALUES ('vk:2000000001',1,11,'introduction',0,'delivered',110,'receipt-1'),
             ('vk:2000000001',1,12,'update',12,'pending',NULL,NULL),
             ('vk:2000000001',1,12,'owner',0,'unknown',NULL,NULL),
             ('vk:2000000002',2,11,'introduction',0,'delivered',120,'receipt-2');
    DELETE FROM chat_connections WHERE generation=2;
    INSERT INTO chat_connections(chat_id,generation,revision,state,established)
      VALUES ('vk:2000000002',3,0,'active',1);
    INSERT INTO disclosure_publications(chat_id,generation,version,kind,slot,state)
      VALUES ('vk:2000000002',3,12,'introduction',0,'sending'),
             ('vk:2000000002',3,12,'update',12,'cancelled');
    INSERT INTO personal_profile_choices(chat_id,generation,user_id,disabled_at)
      VALUES ('vk:2000000001',1,'vk:42',218);
    INSERT INTO personal_retained_denials VALUES ('vk:2000000002',3,'vk:41');
    INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
      VALUES ('vk:2000000001','101','vk:41','Автор','user','Пенёк, привет',220);
    INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,route_kind,route_mode,route_group,disclosure_version)
      VALUES ('vk:2000000001',1,last_insert_rowid(),220,60220,'queued','name','normal',1,11);
  `);
}
