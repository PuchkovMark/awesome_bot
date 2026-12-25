import { expect, test } from 'vitest';
import { readMemberCard } from '../../src/app/cabinet-member-card';
import { metricsWindow } from '../../src/core/chat-request-metrics';
import { memberReport } from '../../src/storage/cabinet-participants';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { alice, group, profileFixture } from '../helpers/profile-fact-fixture';
import { recordQueueLoad } from '../helpers/queue-load-fixture';

test('стоимость 12 000 попыток по заданиям и по участникам совпадает в списке и карточке', async () => {
  const f = await profileFixture();
  try {
    const members = Array.from({ length: 120 }, (_, i) => `vk:${1000 + i}` as const);
    const scope = await f.chat(group, members);
    const now = Date.UTC(2026, 11, 23, 12);
    const window = metricsWindow('year', now);
    const life = lifecycleBackend(f.storage);
    life.transaction(scope, (db) => {
      // Каждое второе сообщение получило ответ. У выбранного автора 200 таких обращений.
      db.prepare(
        `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<24000)
         INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,sender_bot)
         SELECT ?, ''||i,'vk:'||(1000+i%120),'Участник '||(i%120),'user','Привет',?-i,0 FROM n`,
      ).run(group, now);
      db.prepare('UPDATE participant_activity_collection SET started_at=? WHERE chat_id=?').run(
        now,
        group,
      );
      db.prepare(
        `INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,outcome,route_group,route_kind,group_reply_assessment)
         SELECT chat_id,?,id,timestamp,timestamp+5000,'terminal','completed',1,'name','name'
         FROM messages WHERE chat_id=? AND id%2=0`,
      ).run(scope.generation, group);
      db.prepare(
        `INSERT INTO chat_metrics_attempts(chat_id,generation,attempt_key,admitted_at,series,input_tokens,output_tokens)
         SELECT chat_id,generation,'job:'||id||':1',received_at,'main',6000,600 FROM queue_jobs WHERE chat_id=?`,
      ).run(group);
    });
    const expected = { attempts: '200', input: '1200000', output: '120000' };
    const user = members[0]!;
    for (const source of ['job', 'participant']) {
      if (source === 'participant') {
        life.transaction(scope, (db) => {
          db.prepare(
            `UPDATE chat_metrics_attempts SET participant_id=(
              SELECT m.user_id FROM queue_jobs j JOIN messages m ON m.id=j.message_id
              WHERE j.id=CAST(substr(attempt_key,5) AS INTEGER))
             WHERE chat_id=? AND generation=?`,
          ).run(group, scope.generation);
        });
      }
      const start = performance.now();
      const list = memberReport(
        f.storage,
        alice,
        scope,
        false,
        window,
        '',
        {
          section: 'activity',
          direction: 'desc',
          sort: 'messages',
          limit: 10,
          offset: 0,
          directory: { form: 'all', search: '' },
        },
        now,
      );
      const middle = performance.now();
      const card = readMemberCard(
        f.storage,
        alice,
        {
          operation: 'member_card',
          view: 'owner',
          chatId: group,
          generation: scope.generation,
          user,
          period: 'year',
          offset: 0,
        },
        true,
        now,
      );
      const listMs = middle - start,
        cardMs = performance.now() - middle;
      expect(list?.members.find((row) => row.user === user)?.model).toMatchObject(expected);
      expect(card?.activity.model).toMatchObject(expected);
      expect(card?.stats.tokens).toMatchObject([{ ...expected, purpose: 'main' }]);
      await recordQueueLoad({ scenario: 'member-history', source, listMs, cardMs });
      expect(Math.max(listMs, cardMs)).toBeLessThan(4000);
    }
  } finally {
    await f.close();
  }
});
