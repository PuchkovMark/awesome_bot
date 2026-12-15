import { createHash, randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ChatAction, ChatChoice } from '../contracts/actions';
import { isVkGroupChat, vkChatId, vkCmid, vkRecord } from '../channels/vk/normalize';
import { VkRequestCancelled } from '../channels/vk/rate-limit';
import type { Access } from './availability';

type Choice = NonNullable<ChatAction['choice']>;
type Token = {
  token: string;
  ordinal: number;
  actor: number | null;
  expires: number | null;
  version: number;
  digest: string;
};
function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
export function observeButtons(db: Database, peer: number, user: number, update: unknown) {
  const info = vkRecord(vkRecord(vkRecord(update)?.object)?.client_info);
  const buttons =
    !!info &&
    (info.inline_keyboard === true || info.inline_keyboard === 1) &&
    Array.isArray(info.button_actions) &&
    info.button_actions.includes('callback');
  db.prepare(
    'INSERT OR REPLACE INTO gateway_clients(peer,actor,buttons,stamp) VALUES(?,?,?,?)',
  ).run(peer, user, Number(buttons), Date.now());
}
export function canUseButtons(db: Database, peer: number, user: number) {
  return !!db
    .prepare(
      'SELECT 1 FROM gateway_clients WHERE peer=? AND actor=? AND buttons=1 AND stamp BETWEEN ? AND ?',
    )
    .get(peer, user, Date.now() - 3600000, Date.now());
}
export function choices(
  db: Database,
  key: string,
  choice: Choice,
  actor: number | null,
  priorKey?: string,
) {
  const { labels, version, expiresAt } = choice;
  if (
    !vkCmid(version) ||
    (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())) ||
    !Array.isArray(labels) ||
    !labels.length ||
    labels.length > 10 ||
    labels.some((s) => typeof s !== 'string' || !s.trim() || Array.from(s).length > 40) ||
    Object.keys(choice).some((k) => !['labels', 'version', 'expiresAt', 'userId'].includes(k))
  )
    throw new VkRequestCancelled();
  const fingerprint = digest(JSON.stringify([labels, actor, version, expiresAt]));
  const prior = priorKey
    ? (db
        .prepare('SELECT * FROM gateway_choices WHERE action=? ORDER BY ordinal')
        .all(priorKey) as Token[])
    : [];
  if (
    prior.length &&
    (prior[0]!.version > version ||
      (prior[0]!.version === version && prior[0]!.digest !== fingerprint))
  )
    throw new VkRequestCancelled();
  const put = db.prepare(
    'INSERT INTO gateway_choices(token,action,ordinal,actor,version,expires,digest) VALUES(?,?,?,?,?,?,?)',
  );
  // При обновлении счёта переиспользуем уже показанные варианты. Ссылка не
  // содержит команды, номера варианта или полномочий пользователя.
  if (prior.length && prior[0]!.digest === fingerprint) {
    for (const entry of prior)
      put.run(entry.token, key, entry.ordinal, actor, version, expiresAt ?? null, fingerprint);
  } else {
    for (let i = 0; i < labels.length; i++)
      put.run(
        randomBytes(18).toString('base64url'),
        key,
        i + 1,
        actor,
        version,
        expiresAt ?? null,
        fingerprint,
      );
  }
  return JSON.stringify(keyboard(db, key, choice));
}
export function keyboard(db: Database, key: string, choice: Choice) {
  const entries = db
    .prepare('SELECT * FROM gateway_choices WHERE action=? ORDER BY ordinal')
    .all(key) as Token[];
  if (entries.length !== choice.labels.length) throw new VkRequestCancelled();
  const buttons = entries.map(({ token, ordinal }) => ({
    action: {
      type: 'callback',
      label: choice.labels[ordinal - 1],
      payload: JSON.stringify({ key: token }),
    },
    color: 'secondary',
  }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  return { inline: true, buttons: rows };
}
function vkObject(value: unknown) {
  try {
    return vkRecord(typeof value === 'string' ? JSON.parse(value) : value);
  } catch {
    return undefined;
  }
}
export function matchesKeyboard(
  db: Database,
  key: string,
  choice: Choice | undefined,
  received: unknown,
) {
  const actual = vkObject(received);
  if (!choice)
    return received == null || (Array.isArray(actual?.buttons) && actual.buttons.length === 0);
  if (!(actual?.inline === true || actual?.inline === 1) || !Array.isArray(actual.buttons))
    return false;
  try {
    const expected = keyboard(db, key, choice).buttons;
    if (expected.length !== actual.buttons.length) return false;
    for (const [index, row] of actual.buttons.entries()) {
      if (!Array.isArray(row) || row.length !== expected[index]?.length) return false;
      for (const [column, button] of row.entries()) {
        const action = vkRecord(vkRecord(button)?.action);
        const expectedAction = expected[index]?.[column]?.action;
        const value = vkObject(action?.payload);
        if (
          !expectedAction ||
          action?.type !== 'callback' ||
          action.label !== expectedAction.label ||
          !value ||
          Object.keys(value).length !== 1 ||
          value.key !== vkObject(expectedAction.payload)?.key
        )
          return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
export function readButton(
  db: Database,
  community: number,
  access: Access,
  update: unknown,
  epoch?: string,
) {
  const event = vkRecord(update);
  if (event?.type !== 'message_event' || event.group_id !== community) return;
  const object = vkRecord(event.object);
  const peer = vkCmid(object?.peer_id),
    user = vkCmid(object?.user_id),
    cmid = vkCmid(object?.conversation_message_id);
  const eventId = object?.event_id,
    payload = vkRecord(object?.payload);
  if (
    !peer ||
    !user ||
    !cmid ||
    !payload ||
    Object.keys(payload).length !== 1 ||
    typeof payload.key !== 'string' ||
    typeof eventId !== 'string' ||
    !eventId ||
    eventId.length > 255
  )
    return;
  const scope = access.check(peer);
  const group = isVkGroupChat(peer);
  if (group ? !scope?.verified || !scope.allowed : !epoch || peer !== user) return;
  const match = db
    .prepare(
      `SELECT c.*,a.role,a.purpose,a.target,a.generation FROM gateway_choices c
    JOIN gateway_actions a ON a.key=c.action WHERE c.token=? AND a.peer=? AND a.cmid=? AND a.state='confirmed'
    AND a.generation=? AND a.epoch=? AND a.role=? AND (c.actor IS NULL OR c.actor=?) AND (c.expires IS NULL OR c.expires>?)
    AND NOT EXISTS (SELECT 1 FROM gateway_actions newer WHERE newer.peer=a.peer AND newer.generation=a.generation AND newer.epoch=a.epoch AND newer.target=a.cmid AND newer.kind='edit' AND newer.revision>a.revision AND newer.state<>'rejected')`,
    )
    .get(
      payload.key,
      peer,
      cmid,
      group ? scope?.generation : 0,
      group ? '' : epoch,
      group ? 'bot' : 'harness',
      user,
      Date.now(),
    ) as
    | (Token & { purpose: ChatChoice['purpose'] | 'question'; target: number; generation: number })
    | undefined;
  if (!match) return;
  const receipt = digest(JSON.stringify([community, peer, eventId]));
  const recorded = db
    .prepare('INSERT OR IGNORE INTO gateway_button_events(event,stamp) VALUES(?,?)')
    .run(receipt, Date.now());
  if (!recorded.changes) return;
  return {
    chatId: vkChatId(peer),
    generation: match.generation,
    userId: vkChatId(user),
    messageId: String(cmid),
    purpose: match.purpose,
    version: match.version,
    index: match.ordinal,
    eventId: receipt,
    sequence: Number(recorded.lastInsertRowid),
    source: match.target,
  };
}
