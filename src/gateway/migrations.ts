import { vkPrivateBridge } from '../storage/migrations/087-vk-private-bridge';
import { privateTurnDeadline } from '../storage/migrations/100-private-turn-deadline';
import { ownerVkRouting } from '../storage/migrations/103-owner-vk-routing';
import { gatewayDeliverySql } from './delivery';

// Не создаём журнал, таблицы пользователей, документов и инструментов Пенька.
export const gatewaySchemaV1 = [
  vkPrivateBridge.sql,
  privateTurnDeadline.sql,
  ownerVkRouting.sql,
  gatewayDeliverySql,
  `
CREATE TABLE gateway_stream(
 id INTEGER PRIMARY KEY CHECK(id=1),community INTEGER NOT NULL,position TEXT,
 gap INTEGER NOT NULL DEFAULT 0,ready INTEGER NOT NULL DEFAULT 1,received INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE gateway_chats (
 peer INTEGER PRIMARY KEY, generation INTEGER NOT NULL, allowed INTEGER NOT NULL, verified INTEGER NOT NULL
) STRICT;
CREATE TABLE gateway_receipts (
 key TEXT PRIMARY KEY, state TEXT NOT NULL, stamp INTEGER NOT NULL, send_id INTEGER
) STRICT;
CREATE TABLE gateway_uploads (
 peer INTEGER NOT NULL, reference TEXT NOT NULL, created INTEGER NOT NULL, generation INTEGER,epoch TEXT,
 PRIMARY KEY(peer,reference)
) STRICT;
PRAGMA user_version=1;
`,
].join('\n');

// В шлюзе нет текстов вопросов, ответов и файлов. Отпечатки позволяют проверить
// тот же запрос и видимый результат, не сохраняя переписку приложений.
export const gatewayActionsSql = `
ALTER TABLE gateway_uploads ADD COLUMN bytes INTEGER;
CREATE TABLE gateway_actions (
 key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, peer INTEGER NOT NULL,
 generation INTEGER NOT NULL, epoch TEXT NOT NULL, role TEXT NOT NULL,
 purpose TEXT NOT NULL, kind TEXT NOT NULL, target INTEGER,
 revision INTEGER NOT NULL, cmid INTEGER, send_id INTEGER,
 state TEXT NOT NULL CHECK(state IN ('pending','confirmed','rejected')),
 stamp INTEGER NOT NULL, content TEXT NOT NULL, attachments TEXT NOT NULL
) STRICT;
CREATE INDEX gateway_action_source ON gateway_actions(peer, generation, epoch, cmid, revision);
CREATE UNIQUE INDEX gateway_action_edit ON gateway_actions(peer, generation, epoch, target)
 WHERE kind='edit' AND state='pending';
CREATE UNIQUE INDEX gateway_action_send ON gateway_actions(peer,send_id) WHERE send_id IS NOT NULL;
CREATE TABLE gateway_choices (
 token TEXT NOT NULL, action TEXT NOT NULL REFERENCES gateway_actions(key) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, actor INTEGER, version INTEGER NOT NULL, expires INTEGER, digest TEXT NOT NULL,
 UNIQUE(action,ordinal)
) STRICT;
CREATE INDEX gateway_choice_token ON gateway_choices(token);
CREATE TABLE gateway_button_events (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT UNIQUE NOT NULL, stamp INTEGER NOT NULL
) STRICT;
CREATE TABLE gateway_private_buttons(
 peer INTEGER NOT NULL,epoch TEXT NOT NULL,source INTEGER NOT NULL,event TEXT NOT NULL,
 cmid INTEGER NOT NULL,ordinal INTEGER NOT NULL,version INTEGER NOT NULL,
 PRIMARY KEY(peer,epoch,source)
) STRICT;
CREATE TABLE gateway_private_results(
 peer INTEGER NOT NULL,epoch TEXT NOT NULL,source INTEGER NOT NULL,fingerprint TEXT NOT NULL, text_parts INTEGER NOT NULL,
 PRIMARY KEY(peer,epoch,source)
) STRICT;
CREATE TABLE gateway_clients(
 peer INTEGER NOT NULL, actor INTEGER NOT NULL, buttons INTEGER NOT NULL, stamp INTEGER NOT NULL,
 PRIMARY KEY(peer,actor)
) STRICT;
PRAGMA user_version=2;
`;
export const gatewaySchema = gatewaySchemaV1 + gatewayActionsSql;
