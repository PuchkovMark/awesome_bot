import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';
import type { GenerateImage } from '../src/contracts/image-generation';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import {
  answer,
  chat,
  fixture,
  group,
  mention,
  peer,
} from './helpers/application-response-fixture';

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=';
const previousStates = [
  'missing',
  'pending',
  'unknown',
  'cancelled',
  'outdated',
  'delivered',
] as const;
type Previous = (typeof previousStates)[number];

function beforeUpgrade(path: string, state: Previous) {
  const db = new Database(path);
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 143));
    db.exec(`
      UPDATE lifecycle_clock SET value=1;
      INSERT INTO disclosure_versions(version,required_version,provider,data_policy,storage_policy,
        details_text,details_url,owner_contact,created_at)
        VALUES (11,11,'test','test','test','test','https://example.invalid','test',101),
               (12,12,'test','test','test','test','https://example.invalid','test',201);
    `);
    db.prepare(
      "INSERT INTO chats(chat_id,timezone,enabled,created_at,response_mode) VALUES(?,'UTC',1,100,'normal')",
    ).run(chat);
    db.prepare(
      "INSERT INTO chat_connections(chat_id,generation,revision,state,established) VALUES(?,1,0,'active',1)",
    ).run(chat);
    if (state === 'missing') return;
    const delivered = state === 'delivered' || state === 'outdated';
    db.prepare(
      `INSERT INTO disclosure_publications(chat_id,generation,version,kind,slot,state,delivered_at,receipt)
      VALUES(?,1,?,'introduction',0,?,?,?)`,
    ).run(
      chat,
      state === 'outdated' ? 11 : 12,
      delivered ? 'delivered' : state,
      delivered ? 150 : null,
      delivered ? 'receipt' : null,
    );
  } finally {
    db.close();
  }
}

test.each(['normal', 'active', ...previousStates] as const)(
  'вопрос и рисунок без проверки условий, исходное состояние %s',
  async (state) => {
    const generateImage = vi
      .fn<GenerateImage>()
      .mockResolvedValue({ kind: 'ready', photo: { mediaType: 'image/png', base64: image } });
    const uploadReplyPhoto = vi.fn(async () => 'photo-' + group + '_45');
    const app = await fixture({
      active: state === 'active',
      ...(state !== 'normal' &&
        state !== 'active' && {
          existingChat: (path: string) => beforeUpgrade(path, state),
        }),
      generateImage,
      uploadReplyPhoto,
      threshold: 20,
      limit: 20,
    });
    try {
      expect(
        app.db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name IN ('disclosure_versions','disclosure_publications','reminder_list_disclosures')",
          )
          .all(),
      ).toEqual([]);
      const fresh = state === 'normal' || state === 'active';
      expect(app.introductions.filter((s) => s.peer_id === peer)).toHaveLength(fresh ? 1 : 0);
      if (fresh) {
        app.db
          .prepare(
            "UPDATE chat_introductions SET state='unknown',receipt=NULL,delivered_at=NULL WHERE chat_id=?",
          )
          .run(app.scope.chatId);
      } else {
        expect(
          app.db.prepare('SELECT state,receipt FROM chat_introductions WHERE chat_id=?').get(chat),
        ).toEqual({ state: 'existing', receipt: null });
        expect(
          app.db
            .prepare('SELECT version FROM historical_deliveries WHERE chat_id=?')
            .pluck()
            .all(chat),
        ).toEqual(state === 'outdated' ? [11] : state === 'delivered' ? [12] : []);
      }
      const question = app.submit('Пенёк, когда встречаемся?');
      expect((await app.trace(question, 10000)).payload.publication.status).toBe('delivered');
      app.replay(question);
      const ask = async (text: string, parent?: (typeof app.sends)[number]) => {
        app.complete
          .mockResolvedValueOnce({
            kind: 'tool_calls',
            calls: [
              {
                name: 'generate_image',
                id: 'draw',
                arguments: JSON.stringify({ description: 'Два поросёнка' }),
              },
            ],
            text: null,
            usage: { input: 10, output: 5 },
          })
          .mockResolvedValueOnce({ ...answer, text: 'DRAW' });
        const id = app.submit(text, 41, parent);
        const trace = await app.trace(id, 10000);
        expect(trace.payload.publication.status).toBe('delivered');
        expect(trace.payload.disclosure).toBeUndefined();
        const sent = app.sends.filter((s) => s.reply_message?.conversation_message_id === id);
        expect(sent).toHaveLength(1);
        expect(sent[0]?.attachments?.[0]).toMatchObject({ type: 'photo' });
        app.replay(id);
        return sent[0]!;
      };
      const first = await ask('Пенёк, нарисуй двух поросят');
      await ask(mention + ' нарисуй двух поросят');
      await ask('Нарисуй ещё двух поросят', first);
      await app.journaled(app.submit('Спасибо', 42));
      expect(generateImage).toHaveBeenCalledTimes(3);
      expect(uploadReplyPhoto).toHaveBeenCalledTimes(3);
      expect(
        app.sends.filter((s) => s.reply_message?.conversation_message_id === question),
      ).toHaveLength(1);
      expect(app.sends.filter((s) => s.attachments?.length)).toHaveLength(3);
      expect(app.introductions).toHaveLength(fresh ? 1 : 0);
    } finally {
      await app.close();
    }
  },
  35000,
);
