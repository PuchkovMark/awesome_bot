import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { WebConfig } from '../config/application';
import { isInstallationOwner } from '../core/authorization/policy';
import type { SafeLogger, LogEvent } from '../logger/types';
import type { WebAuthStore } from '../storage/web-auth-store';
import { credential, sessionCookie, setCookie } from './session';

export type WebOperation = Extract<LogEvent, { event: 'web_request' }>['operation'];

export function reply(response: ServerResponse, status: number, body?: object) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(body && JSON.stringify(body));
}

export function createWebServer(
  config: WebConfig,
  store: WebAuthStore,
  options: { logger?: SafeLogger } = {},
) {
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const path = request.url?.split('?', 1)[0];
    const operation: WebOperation =
      path === '/api/owner' ? 'owner' : path === '/api/logout' ? 'logout' : 'unknown';
    response.once('finish', () =>
      options.logger?.event(
        { event: 'web_request', operation, status: response.statusCode },
        'info',
      ),
    );
    try {
      if (request.method === 'POST' && request.headers.origin !== config.origin)
        return reply(response, 403, { error: 'wrong_origin' });
      const auth = credential(request);
      if (operation === 'owner' && request.method === 'GET') {
        const user = auth && store.owner(auth.hash, auth.kind);
        if (!user) return reply(response, 401, { error: 'sign_in_required' });
        if (!isInstallationOwner(user, config.ownerId))
          return reply(response, 403, { error: 'forbidden' });
        return reply(response, 200, { role: 'owner' });
      }
      if (operation === 'logout' && request.method === 'POST') {
        if (auth) store.revoke(auth.hash, auth.kind);
        if (request.headers.authorization === undefined)
          response.setHeader('Set-Cookie', setCookie(sessionCookie, '', 0));
        return reply(response, 204);
      }
      reply(response, 404, { error: 'not_found' });
    } catch {
      reply(response, 503, { error: 'unavailable' });
    }
  });
}
