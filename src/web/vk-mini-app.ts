import { createHmac, timingSafeEqual } from 'node:crypto';
import type { WebConfig } from '../config/application';
import type { UserId } from '../contracts/identifiers';
import { isInstallationOwner } from '../core/authorization/policy';
import type { WebAuthStore } from '../storage/web-auth-store';
import { WebError } from './http';
import { digest, issueSession, loginLifetime } from './session';

export function miniSession(config: WebConfig, store: WebAuthStore, raw: unknown, now: number) {
  if (!config.miniAppId || !config.miniSecret) throw new WebError(503, 'mini_not_configured');
  const invalid = () => new WebError(401, 'invalid_launch');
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
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw invalid();
  const user = values.get('vk_user_id') ?? '';
  const stamp = values.get('vk_ts') ?? '';
  if (
    values.get('vk_app_id') !== config.miniAppId ||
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
  if (!Number.isSafeInteger(issuedAt) || issuedAt > now || validUntil <= now) throw invalid();
  const userId: UserId = `vk:${user}`;
  if (!isInstallationOwner(userId, config.ownerId)) throw new WebError(403, 'forbidden');
  const session = issueSession(userId, 'mini', now);
  if (!store.finishMini(digest(expected), validUntil, session.record)) throw invalid();
  return session.token;
}
