import type { Database } from 'better-sqlite3';
import type { VkApi } from '../channels/vk/api';
import { imageType } from '../channels/vk/message-photo';
import { vkRecord, vkCmid } from '../channels/vk/normalize';
import { signedParts } from '../channels/vk/outbound-text';
import type { BridgeReply, BridgeFile } from '../channels/vk/private-bridge';
import { vkVoiceMessage } from '../channels/vk/voice-message';
import type { PendingTurn, PrivateBridgeStore } from '../storage/vk-private-bridge';
import {
  actionHash,
  deliverAction,
  matchesPublication,
  type ActionReceipt,
} from './action-delivery';
import { validDocument } from './attachments';

interface Guard {
  signal: AbortSignal;
  isCurrent(): boolean;
}
export type PersonalMedia = 'privatePhoto' | 'privateVoice';
const types: Record<string, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  md: 'text/plain',
  json: 'application/json',
  csv: 'text/csv',
};

export function privateDelivery(
  db: Database,
  store: PrivateBridgeStore,
  api: VkApi,
  enabled: readonly PersonalMedia[],
  media?: typeof fetch,
) {
  const { peer, community } = store;
  const voice = vkVoiceMessage(api, community, media);
  async function upload(file: BridgeFile, guard: Guard) {
    const bytes = Buffer.from(file.data, 'base64');
    if (
      !bytes.length ||
      bytes.length > 8 * 1024 * 1024 ||
      bytes.toString('base64') !== file.data ||
      !guard.isCurrent()
    )
      return;
    if (file.type === 'image/png' || file.type === 'image/jpeg') {
      if (!enabled.includes('privatePhoto') || imageType(bytes) !== file.type) return;
      return api.uploadReplyPhoto?.(peer, { mediaType: file.type, base64: file.data });
    }
    if (file.type === 'audio/wav') {
      if (
        !enabled.includes('privateVoice') ||
        bytes.length <= 44 ||
        bytes.toString('ascii', 0, 4) !== 'RIFF' ||
        bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
        bytes.readUInt32LE(4) !== bytes.length - 8 ||
        bytes.readUInt16LE(20) !== 1 ||
        bytes.readUInt32LE(24) !== 24000
      )
        return;
      const saved = await voice.upload(`vk:${peer}`, bytes, guard);
      return saved ? 'audio_message' + saved.replace(':', '_') : undefined;
    }
    const ext = file.name.toLowerCase().split('.').at(-1)!;
    if (!Object.hasOwn(types, ext) || types[ext] !== file.type || !validDocument(file.name, bytes))
      return;
    return api.uploadBridgeDocument?.(peer, { name: file.name, bytes, mediaType: file.type });
  }
  const receipt = (epoch: string, id: number) =>
    db
      .prepare(
        "SELECT * FROM gateway_actions WHERE peer=? AND epoch=? AND send_id=? AND role='harness' AND purpose='result'",
      )
      .get(peer, epoch, id) as ActionReceipt | undefined;
  return {
    delivered(epoch: string) {
      if (!store.owner.current(epoch)) return [];
      // Квитанция могла потеряться между фиксацией результата и ответом на /reply.
      // Выдаём только технические номера тех частей, чья публикация подтверждена.
      const rows = db
        .prepare(
          `SELECT r.cmid AS cmid, d.received AS messageId, g.text_parts AS textParts, r.parts AS parts
        FROM gateway_private_results g JOIN vk_private_routes r
        ON r.epoch=g.epoch AND r.peer=g.peer AND r.cmid=g.source
        JOIN vk_private_deliveries d ON d.community=r.community AND d.peer=r.peer AND d.cmid=r.cmid AND d.part=0
        WHERE r.community=? AND r.peer=? AND r.epoch=? AND r.state='done' AND d.received IS NOT NULL
        ORDER BY r.cmid DESC LIMIT 100`,
        )
        .all(community, peer, epoch) as {
        cmid: number;
        messageId: number;
        textParts: number;
        parts: number;
      }[];
      const confirmed = db
        .prepare(
          `SELECT d.part AS part FROM vk_private_deliveries d
        JOIN gateway_actions a ON d.peer=a.peer AND d.send_id=a.send_id AND d.received=a.cmid
        WHERE d.community=? AND d.peer=? AND d.cmid=? AND a.epoch=? AND a.state='confirmed'
          AND a.role='harness' AND a.purpose='result' AND a.attachments<>? ORDER BY d.part`,
        )
        .pluck();
      return rows.map(({ cmid, messageId, textParts, parts }) => ({
        cmid,
        messageId,
        files:
          parts > textParts
            ? confirmed
                .all(community, peer, cmid, epoch, actionHash(''))
                .map((index) => Number(index) - textParts + 1)
            : [],
      }));
    },
    // Только команда уже выданного хода. Сверяем ровно один доставленный
    // текстовый ответ, опубликованный после приёма команды в той же привязке.
    confirmedBy(row: PendingTurn, receipt: unknown) {
      const claim = vkRecord(receipt);
      const source = vkCmid(claim?.completedBy),
        messageId = vkCmid(claim?.messageId);
      if (
        !source ||
        !messageId ||
        source >= row.cmid ||
        !claim ||
        Object.keys(claim).length !== 3 ||
        typeof claim.text !== 'string' ||
        !claim.text ||
        claim.text.length > 256 ||
        row.route !== 'harness' ||
        !row.issued ||
        row.parts !== null ||
        !store.owner.current(row.epoch)
      )
        return;
      const digest = store.owner.digest(row.epoch, JSON.stringify({ text: claim.text, files: [] }));
      const confirmed = db
        .prepare(
          `SELECT 1 FROM gateway_private_results g
        JOIN vk_private_routes r ON r.epoch=g.epoch AND r.peer=g.peer AND r.cmid=g.source
        JOIN vk_private_deliveries d ON d.community=r.community AND d.peer=r.peer AND d.cmid=r.cmid
        JOIN gateway_actions a ON a.epoch=g.epoch AND a.peer=d.peer AND a.send_id=d.send_id AND a.cmid=d.received
        WHERE r.community=? AND r.peer=? AND r.epoch=? AND r.cmid=? AND r.route='harness'
          AND r.state='done' AND r.parts=1 AND g.text_parts=1 AND g.fingerprint=?
          AND d.received=? AND d.part=0 AND a.state='confirmed' AND a.role='harness'
          AND a.purpose='result' AND a.stamp>=? AND a.attachments=?`,
        )
        .get(
          community,
          peer,
          row.epoch,
          source,
          digest,
          messageId,
          row.accepted_at,
          actionHash(''),
        );
      return confirmed ? messageId : undefined;
    },
    async publish(row: PendingTurn, reply: BridgeReply, guard: Guard) {
      if (!guard.isCurrent() || !store.owner.current(row.epoch)) return;
      const parts = signedParts(reply.text, '[OpenClaw] ');
      const count = parts.length + reply.files.length;
      const fingerprint = store.owner.digest(row.epoch, JSON.stringify(reply));
      const args = [peer, row.epoch, row.cmid];
      const claim = db.transaction(() => {
        db.prepare(
          'INSERT OR IGNORE INTO gateway_private_results(peer,epoch,source,fingerprint,text_parts) VALUES(?,?,?,?,?)',
        ).run(...args, fingerprint, parts.length);
        const current = db
          .prepare(
            'SELECT fingerprint FROM gateway_private_results WHERE peer=? AND epoch=? AND source=?',
          )
          .pluck()
          .get(...args);
        return current === fingerprint && store.publishing(row, count);
      })();
      if (!claim) return;
      const files: number[] = [];
      for (let index = 0; index < count; index++) {
        if (!guard.isCurrent()) return;
        const part = store.part(row.cmid, index);
        const old = receipt(row.epoch, part.send_id);
        const file = reply.files[index - parts.length];
        if (part.received) {
          if (file && old && old.attachments !== actionHash(''))
            files.push(index - parts.length + 1);
          continue;
        }
        // Если запрос мог уйти, доступна лишь сверка с теми же байтами.
        if (part.started_at && !old) return;
        let reference: string | undefined;
        if (file && !old) {
          const uploaded = await upload(file, guard).catch(() => undefined);
          if (!guard.isCurrent()) return;
          if (
            uploaded &&
            /^(?:photo|doc|audio_message)-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9]+)?$/u.test(uploaded)
          )
            reference = uploaded;
        }
        const attached = old ? old.attachments !== actionHash('') : !!reference;
        const text = file
          ? '[OpenClaw] ' + (attached ? 'Файл «' : 'Не удалось передать «') + file.name + '».'
          : parts[index]!;
        if (!part.started_at) store.startPart(row.cmid, index);
        const result = await deliverAction({
          db,
          api,
          guard,
          peer,
          community,
          role: 'harness',
          digest: (value) => store.owner.digest(row.epoch, value),
          generation: 0,
          epoch: row.epoch,
          purpose: 'result',
          randomId: part.send_id,
          action: {
            id: 'answer-' + row.cmid + '-' + index,
            kind: 'publish',
            purpose: 'reply',
            text,
          },
          ...(reference && { references: [reference] }),
        });
        if (!guard.isCurrent() || result.status !== 'confirmed' || !result.messageId) return;
        store.delivered(row.cmid, index, Number(result.messageId));
        if (file && attached) files.push(index - parts.length + 1);
      }
      return { files, messageId: store.part(row.cmid, 0).received };
    },
    async reconcile(row: PendingTurn, count: number, guard: Guard) {
      const known = db
        .prepare('SELECT 1 FROM gateway_private_results WHERE peer=? AND epoch=? AND source=?')
        .get(peer, row.epoch, row.cmid);
      if (!known) return;
      for (let index = 0; index < count; index++) {
        const part = store.part(row.cmid, index);
        if (part.received) continue;
        const prior = receipt(row.epoch, part.send_id);
        if (
          !prior ||
          prior.state === 'rejected' ||
          !guard.isCurrent() ||
          !store.owner.current(row.epoch)
        )
          return false;
        const page = vkRecord(
          await api.request('messages.getHistory', { peer_id: peer, count: 200 }, guard),
        );
        const matches = Array.isArray(page?.items)
          ? page.items
              .map(vkRecord)
              .filter(
                (m) =>
                  m &&
                  m.random_id === part.send_id &&
                  matchesPublication(m, prior, community, (value) =>
                    store.owner.digest(row.epoch, value),
                  ),
              )
          : [];
        const cmid = matches.length === 1 && vkCmid(matches[0]?.conversation_message_id);
        if (
          !cmid ||
          (prior.cmid !== null && prior.cmid !== cmid) ||
          !guard.isCurrent() ||
          !store.owner.current(row.epoch)
        )
          return false;
        db.prepare(
          "UPDATE gateway_actions SET state='confirmed',cmid=? WHERE key=? AND state='pending'",
        ).run(cmid, prior.key);
        store.delivered(row.cmid, index, cmid);
      }
      return true;
    },
  };
}
