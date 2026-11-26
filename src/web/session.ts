import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { UserId } from '../contracts/identifiers';
import type { WebSessionKind } from '../storage/web-auth-store';

export const sessionCookie = '__Host-awesome-owner';
export const flowCookie = '__Host-awesome-vkid';
export const loginLifetime = 5 * 60_000;
export const sessionLifetime = 8 * 60 * 60_000;

export function randomToken() {
  return randomBytes(32).toString('base64url');
}
export function digest(value: string) {
  return createHash('sha256').update(value).digest('base64url');
}
export function setCookie(name: string, value: string, seconds: number) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;
}
export function readCookie(request: IncomingMessage, name: string) {
  const prefix = name + '=';
  const matches = (request.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix));
  const token = matches.length === 1 ? matches[0]!.slice(prefix.length) : '';
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}
export function credential(request: IncomingMessage) {
  const header = request.headers.authorization;
  if (header !== undefined) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header)?.[1];
    return token ? { hash: digest(token), kind: 'mini' as const } : undefined;
  }
  const token = readCookie(request, sessionCookie);
  return token ? { hash: digest(token), kind: 'browser' as const } : undefined;
}
export function issueSession(userId: UserId, kind: WebSessionKind, now: number) {
  const token = randomToken();
  return { token, record: { hash: digest(token), userId, kind, expiresAt: now + sessionLifetime } };
}
