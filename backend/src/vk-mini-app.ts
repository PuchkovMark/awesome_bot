import { createHmac, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebConfig } from './config';
import type { UserId } from '../../src/contracts/identifiers';
import { isInstallationOwner } from '../../src/core/authorization/policy';
import type { WebAuthStore } from './web-auth-store';
import type { WebFailureReason } from '../../src/logger/types';
import { WebError } from '../../src/http/json-body';
import { digest, issueSession, loginLifetime } from './session';

const maxLaunchWaitMs = 10_000;

export async function miniSession(
  config: WebConfig,
  store: WebAuthStore,
  raw: unknown,
  clock: () => number,
  signal: AbortSignal,
  allowLocal?: (user: UserId) => Promise<boolean>,
) {
  if (!config.miniAppId || !config.miniSecret) throw new WebError(503, 'mini_not_configured');
  const invalid = (reason?: WebFailureReason) => new WebError(401, 'invalid_launch', reason);
  if (typeof raw !== 'string') throw invalid();
  const params = new URLSearchParams(raw);
  const signatures = params.getAll('sign');
  const signature = signatures[0] ?? '';
  if (signatures.length !== 1 || signature.length !== 43 || /[^A-Za-z0-9_-]/.test(signature))
    throw invalid();
  const values = new Map<string, string>();
  for (const [key, value] of params) {
    if (!key.startsWith('vk_')) continue;
    if (values.has(key) || key.length === 3 || /[^a-z0-9_]/.test(key)) throw invalid();
    values.set(key, value);
  }
  const canonical = [...values.keys()]
    .sort()
    .map((key) => key + '=' + encodeURIComponent(values.get(key)!))
    .join('&');
  const expected = createHmac('sha256', config.miniSecret).update(canonical).digest('base64url');
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
    throw invalid('mini_signature_mismatch');
  if (values.get('vk_app_id') !== config.miniAppId) throw invalid('mini_app_mismatch');
  const user = values.get('vk_user_id') ?? '';
  const stamp = values.get('vk_ts') ?? '';
  if (
    !Number.isSafeInteger(Number(user)) ||
    Number(user) <= 0 ||
    String(Number(user)) !== user ||
    !Number.isSafeInteger(Number(stamp)) ||
    Number(stamp) <= 0 ||
    String(Number(stamp)) !== stamp
  )
    throw invalid();
  const issuedAt = Number(stamp) * 1000;
  const validUntil = issuedAt + loginLifetime;
  if (!Number.isSafeInteger(issuedAt)) throw invalid();
  const userId: UserId = `vk:${user}`;
  let now = clock();
  if (validUntil <= now) throw invalid('mini_expired');
  const admitted = isInstallationOwner(userId, config.ownerId) || (await allowLocal?.(userId));
  if (issuedAt > now) {
    if (!admitted) throw invalid();
    const waitMs = issuedAt - now;
    if (waitMs <= maxLaunchWaitMs) {
      // Таймер может сработать чуть раньше. Перепроверяем часы до исходного срока ожидания.
      const deadline = performance.now() + waitMs + 1;
      do {
        await delay(Math.max(1, Math.ceil(deadline - performance.now())), undefined, { signal });
        now = clock();
      } while (now < issuedAt && performance.now() < deadline);
    }
    if (issuedAt > now) throw invalid('mini_issued_in_future');
  }
  if (validUntil <= now) throw invalid('mini_expired');
  if (!admitted) throw new WebError(403, 'forbidden');
  signal.throwIfAborted();
  const session = issueSession(userId, 'mini', now);
  if (!store.finishMini(digest(expected), validUntil, session.record))
    throw invalid(validUntil <= clock() ? 'mini_expired' : 'mini_already_used');
  return session.token;
}
