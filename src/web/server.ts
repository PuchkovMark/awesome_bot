import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { WebConfig } from '../config/application';
import { isInstallationOwner } from '../core/authorization/policy';
import type { SafeLogger, LogEvent } from '../logger/types';
import type { WebAuthStore } from '../storage/web-auth-store';
import {
  credential,
  flowCookie,
  loginLifetime,
  readCookie,
  sessionCookie,
  sessionLifetime,
  setCookie,
} from './session';
import { readBody, WebError } from './http';
import { beginVkId, finishVkId } from './vk-id';
import { miniSession } from './vk-mini-app';

export type WebOperation = Extract<LogEvent, { event: 'web_request' }>['operation'];
const routes = new Map<string, WebOperation>([
  ['/api/owner', 'owner'],
  ['/api/logout', 'logout'],
  ['/api/auth/vk-id/start', 'vk_start'],
  ['/api/auth/vk-id/finish', 'vk_return'],
  ['/api/auth/mini', 'mini'],
]);

export function reply(response: ServerResponse, status: number, body?: object) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(body && JSON.stringify(body));
}

export function createWebServer(
  config: WebConfig,
  store: WebAuthStore,
  options: { logger?: SafeLogger; fetcher?: typeof fetch; clock?: () => number } = {},
) {
  const clock = options.clock ?? Date.now;
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const path = request.url?.split('?', 1)[0];
    const operation = routes.get(path ?? '') ?? 'unknown';
    response.once('finish', () =>
      options.logger?.event(
        { event: 'web_request', operation, status: response.statusCode },
        'info',
      ),
    );
    try {
      if (request.method === 'POST' && request.headers.origin !== config.origin)
        return reply(response, 403, { error: 'wrong_origin' });
      if (operation === 'vk_start' && request.method === 'POST') {
        const started = beginVkId(config, store, readCookie(request, flowCookie), clock());
        response.setHeader(
          'Set-Cookie',
          setCookie(flowCookie, started.binding, loginLifetime / 1000),
        );
        return reply(response, 200, { url: started.url });
      }
      if (operation === 'vk_return' && request.method === 'POST') {
        const token = await finishVkId(
          config,
          store,
          readCookie(request, flowCookie),
          await readBody(request),
          options.fetcher ?? fetch,
          clock,
        );
        response.setHeader('Set-Cookie', setCookie(sessionCookie, token, sessionLifetime / 1000));
        return reply(response, 200, { role: 'owner' });
      }
      if (operation === 'mini' && request.method === 'POST') {
        const body = await readBody(request);
        return reply(response, 200, { token: miniSession(config, store, body.launch, clock()) });
      }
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
    } catch (error) {
      if (error instanceof WebError) return reply(response, error.status, { error: error.reason });
      reply(response, 503, { error: 'unavailable' });
    }
  });
}
