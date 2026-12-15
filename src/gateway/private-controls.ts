import type { Database } from 'better-sqlite3';
import type { ActionCapability, ChatAction } from '../contracts/actions';
import type { PendingTurn, PrivateBridgeStore } from '../storage/vk-private-bridge';
import type { VkApi } from '../channels/vk/api';
import { vkRecord } from '../channels/vk/normalize';
import { deliverAction, matchesPublication, publication } from './action-delivery';
import { canUseButtons } from './choices';

const stages: Record<string, string> = {
  running: 'Задание принято. Работаю.',
  stopping: 'Остановка запрошена. Результат пока неизвестен.',
  stopped: 'Остановлено. Уже выполненные действия сохранены.',
  ready: 'Результат готов. Доставка ещё не подтверждена.',
  files: 'Файлы готовы. Доставка ещё не подтверждена.',
  question:
    'В каком формате прислать презентацию? Ответьте на это сообщение «PPTX», «PDF» или «Оба».',
};
type Press = { eventId: string; messageId: string; index: number; version: number; source: number };
export function privateControls(
  db: Database,
  store: PrivateBridgeStore,
  api: VkApi,
  extensions: readonly ActionCapability[],
) {
  const { peer, community } = store;
  // Держим первое нажатие до получения результата, чтобы потеря /pulse не потеряла выбор.
  return {
    button(event: Press) {
      const epoch = store.link()?.epoch;
      if (!extensions.includes('buttons') || !epoch) return;
      const original = store.owner.author(epoch, Number(event.messageId));
      if (
        original?.role === 'harness' &&
        original.question === 'question' &&
        original.harnessInput === event.source
      )
        db.prepare(
          'INSERT OR IGNORE INTO gateway_private_buttons(peer,epoch,source,event,cmid,ordinal,version) VALUES(?,?,?,?,?,?,?)',
        ).run(
          peer,
          epoch,
          event.source,
          event.eventId,
          Number(event.messageId),
          event.index,
          event.version,
        );
    },
    pulse(epoch: string) {
      db.prepare(
        `DELETE FROM gateway_private_buttons AS b WHERE b.peer=? AND NOT EXISTS
        (SELECT 1 FROM vk_private_routes r WHERE r.peer=b.peer AND r.epoch=b.epoch AND r.cmid=b.source AND r.state='pending' AND r.timed_out IS NULL)`,
      ).run(peer);
      if (!store.owner.current(epoch)) return [];
      return db
        .prepare(
          'SELECT event AS id,cmid AS messageId,version,ordinal AS "index" FROM gateway_private_buttons WHERE peer=? AND epoch=? ORDER BY source LIMIT 100',
        )
        .all(peer, epoch);
    },
    async update(
      row: PendingTurn,
      stage: string,
      guard: { signal: AbortSignal; isCurrent(): boolean },
    ) {
      const question = stage === 'question';
      const purpose = question ? 'question' : 'status';
      const reject = { status: 'rejected' };
      if (
        !Object.hasOwn(stages, stage) ||
        !guard.isCurrent() ||
        (!question && !extensions.includes('edit'))
      )
        return reject;
      const epoch = row.epoch;
      const digest = (value: string) => store.owner.digest(epoch, value);
      const opened = db
        .prepare(
          `SELECT cmid,state FROM gateway_actions WHERE role='harness' AND peer=? AND epoch=? AND purpose=? AND kind='publish' AND target=?`,
        )
        .get(peer, epoch, purpose, row.cmid) as { cmid: number | null; state: string } | undefined;
      if (opened?.state === 'confirmed' && question)
        return { status: 'confirmed', messageId: String(opened.cmid) };
      const active = opened?.cmid ? publication(db, peer, 0, epoch, opened.cmid) : undefined;
      const text = '[OpenClaw] Задание №' + row.cmid + '. ' + stages[stage];
      if (active) {
        const page = vkRecord(
          await api.request(
            'messages.getByConversationMessageId',
            { peer_id: peer, conversation_message_ids: active.cmid! },
            guard,
          ),
        );
        const source =
          Array.isArray(page?.items) && page.items.length === 1
            ? vkRecord(page.items[0])
            : undefined;
        if (
          !source ||
          source.conversation_message_id !== active.cmid ||
          !guard.isCurrent() ||
          !matchesPublication(source, active, community, digest)
        )
          return reject;
        if (source.text === text) return { status: 'confirmed', messageId: String(active.cmid) };
      }
      const buttons = question && extensions.includes('buttons') && canUseButtons(db, peer, peer);
      const action: ChatAction = {
        id: 'job-' + row.cmid + '-' + (active ? stage : purpose),
        kind: active ? 'edit' : 'publish',
        purpose: 'card',
        target: String(active?.cmid ?? row.cmid),
        text,
        ...(active && { version: active.revision }),
        ...(buttons && {
          choice: {
            userId: `vk:${peer}`,
            version: 1,
            labels: ['PPTX', 'PDF', 'Оба'],
            expiresAt: row.accepted_at + 600_000,
          },
        }),
      };
      return deliverAction({
        db,
        api,
        digest,
        guard,
        peer,
        generation: 0,
        community,
        role: 'harness',
        purpose,
        action,
        epoch,
        choiceActor: peer,
        ...(active && { prior: active }),
      });
    },
  };
}
