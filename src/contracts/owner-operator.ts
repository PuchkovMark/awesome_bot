export type OperatorRequest =
  | { operation: 'operator_link' | 'operator_unlink' | 'operator_link_status' }
  | { operation: 'operator_next' }
  | { operation: 'operator_shown' | 'operator_ack'; requestId: string; ticket: string }
  | { operation: 'operator_chunk'; requestId: string; ticket: string; hash: string; offset: number }
  | { operation: 'operator_ack'; requestId: string; ticket: string; hash: string }
  | {
      operation: 'operator_decide';
      requestId: string;
      ticket: string;
      decision: 'once' | 'cancel';
      reason?: string;
    };
export function isOperatorRequest(request: { operation: string }): request is OperatorRequest {
  return request.operation.startsWith('operator_');
}
/** Вызывать только на закрытом входе SSH-клиента или его приватном IPC. */
export function parseOperatorRequest(value: unknown): OperatorRequest | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v);
  if (
    (v.operation === 'operator_link' ||
      v.operation === 'operator_unlink' ||
      v.operation === 'operator_link_status') &&
    keys.length === 1
  )
    return { operation: v.operation };
  if (v.operation === 'operator_next' && keys.length === 1) return { operation: v.operation };
  if (
    typeof v.requestId !== 'string' ||
    !/^(?:[A-Za-z0-9_-]{1,64}|receipt\.[1-9]\d*)$/u.test(v.requestId) ||
    typeof v.ticket !== 'string' ||
    !/^[a-f0-9]{32}$/u.test(v.ticket)
  )
    return;
  const fields = { requestId: v.requestId, ticket: v.ticket };
  if ((v.operation === 'operator_shown' || v.operation === 'operator_ack') && keys.length === 3)
    return { operation: v.operation, ...fields };
  if (typeof v.hash === 'string' && /^[a-f0-9]{64}$/u.test(v.hash)) {
    if (v.operation === 'operator_ack' && keys.length === 4)
      return { ...fields, operation: v.operation, hash: v.hash };
    if (
      v.operation === 'operator_chunk' &&
      keys.length === 5 &&
      typeof v.offset === 'number' &&
      Number.isSafeInteger(v.offset) &&
      v.offset >= 0
    )
      return { ...fields, operation: v.operation, hash: v.hash, offset: v.offset };
  }
  if (
    v.operation === 'operator_decide' &&
    (v.decision === 'once' || v.decision === 'cancel') &&
    (keys.length === 4 ||
      (keys.length === 5 &&
        v.decision === 'once' &&
        typeof v.reason === 'string' &&
        Buffer.byteLength(v.reason) <= 4096))
  )
    return {
      operation: v.operation,
      ...fields,
      decision: v.decision,
      ...(typeof v.reason === 'string' && { reason: v.reason }),
    };
}
