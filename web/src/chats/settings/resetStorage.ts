import {
  cabinetQuery,
  type CabinetChat,
  type ResetQuery,
} from '../../../../src/contracts/cabinet-bot';

export type ResetTicket = Omit<Extract<ResetQuery, { ticket: string }>, 'operation'>;
type Target = Pick<ResetTicket, 'chatId' | 'generation' | 'revision'>;
const requestKey = (t: Target) => ['cabinet-reset', t.chatId, t.generation, t.revision].join('/');
const receiptKey = (t: Target) => 'cabinet-reset-receipt/' + t.chatId;
export type ResetEntry =
  | { kind: 'blocked' | 'invalid' }
  | { kind: 'ready'; requestId: string | null }
  | { kind: 'checking'; ticket: ResetTicket };

export function readReset(chat: CabinetChat): ResetEntry {
  let saved: string | null, requestId: string | null;
  try {
    saved = sessionStorage.getItem(receiptKey(chat));
    requestId =
      saved === null && chat.state === 'uncertain'
        ? sessionStorage.getItem(requestKey(chat))
        : null;
  } catch {
    return { kind: 'blocked' };
  }
  if (saved === null) {
    if (requestId !== null && !/^[A-Za-z0-9_-]{1,48}$/u.test(requestId)) return { kind: 'invalid' };
    return { kind: 'ready', requestId };
  }
  try {
    const query = cabinetQuery({ ...JSON.parse(saved), operation: 'reset_status' });
    if (
      query?.operation === 'reset_status' &&
      query.chatId === chat.chatId &&
      query.generation <= chat.generation
    ) {
      const { requestId, ticket, chatId, generation, revision } = query;
      return { kind: 'checking', ticket: { requestId, ticket, chatId, generation, revision } };
    }
  } catch {
    /* Повреждённая запись не разрешает новый сброс. */
  }
  return { kind: 'invalid' };
}

function save(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
    return sessionStorage.getItem(key) === value;
  } catch {
    return false;
  }
}
export function saveRequest(chat: CabinetChat, id: string) {
  const entry = readReset(chat);
  return entry.kind === 'ready' && entry.requestId === null && save(requestKey(chat), id);
}
export function saveDecision(chat: CabinetChat, ticket: ResetTicket) {
  const entry = readReset(chat);
  return (
    entry.kind === 'ready' &&
    entry.requestId === ticket.requestId &&
    save(receiptKey(chat), JSON.stringify(ticket))
  );
}
export function clearRequest(target: Target, requestId: string) {
  try {
    const key = requestKey(target);
    if (sessionStorage.getItem(key) === requestId) sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
export function clearReceipt(ticket: ResetTicket) {
  if (!clearRequest(ticket, ticket.requestId)) return;
  try {
    const key = receiptKey(ticket);
    const saved = sessionStorage.getItem(key);
    if (saved === null) return;
    const current = cabinetQuery({ ...JSON.parse(saved), operation: 'reset_status' });
    if (
      current?.operation === 'reset_status' &&
      current.ticket === ticket.ticket &&
      current.requestId === ticket.requestId &&
      current.chatId === ticket.chatId &&
      current.revision === ticket.revision &&
      current.generation === ticket.generation
    )
      sessionStorage.removeItem(key);
  } catch {
    /* Известный исход сохраняется, при следующем входе можно повторить чтение. */
  }
}
