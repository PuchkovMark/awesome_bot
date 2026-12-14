import { vkPrivateBridge } from '../storage/migrations/087-vk-private-bridge';
import { privateTurnDeadline } from '../storage/migrations/100-private-turn-deadline';
import { ownerVkRouting } from '../storage/migrations/103-owner-vk-routing';
import { gatewayDeliverySql } from './delivery';

// Не создаём журнал, таблицы пользователей, документов и инструментов Пенька.
export const gatewaySchema = [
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
