import { cabinetQuery, type CabinetCall, type CabinetValue } from '../contracts/cabinet-bot';
import { createServer } from 'node:http';
import type { WebConfig } from '../config/application';
import { isInstallationOwner } from '../core/authorization/policy';
import type { SafeLogger, LogEvent, WebFailureReason } from '../logger/types';
import type { WebAuthStore } from '../storage/web-auth-store';
import {
  credential,
  digest,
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
import type { CabinetSite } from './site';

export type WebOperation = Extract<LogEvent, { event: 'web_request' }>['operation'];
const routes = new Map<string, WebOperation>([
  ['/api/owner', 'owner'],
  ['/api/cabinet', 'cabinet'],
  ['/api/logout', 'logout'],
  ['/api/auth/vk-id/start', 'vk_start'],
  ['/api/auth/vk-id/finish', 'vk_return'],
  ['/api/auth/mini', 'mini'],
]);

type WebReply =
  | CabinetValue
  | { role: 'owner' }
  | { token: string }
  | { url: string }
  | { error: WebFailureReason; detail?: 'server_clock' };

export function createWebServer(
  config: WebConfig,
  store: WebAuthStore,
  options: {
    logger?: SafeLogger;
    fetcher?: typeof fetch;
    clock?: () => number;
    site?: CabinetSite;
    cabinet?: CabinetCall;
  } = {},
) {
  const clock = options.clock ?? Date.now;
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const path = request.url?.split('?', 1)[0];
    const file = options.site?.get(path ?? '');
    if (file && (request.method === 'GET' || request.method === 'HEAD')) {
      response.writeHead(200, {
        'Content-Type': file.contentType,
        'Content-Length': file.body.length,
      });
      response.end(request.method === 'HEAD' ? undefined : file.body);
      return;
    }
    const operation = routes.get(path ?? '') ?? 'unknown';
    let reason: WebFailureReason | undefined;
    function reply(status: number, body?: WebReply, logReason?: WebFailureReason) {
      if (body && 'error' in body) reason = logReason ?? body.error;
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(body && JSON.stringify(body));
    }
    function endBrowser() {
      const token = readCookie(request, sessionCookie);
      const binding = readCookie(request, flowCookie);
      if (token || binding)
        store.endBrowser(token ? digest(token) : null, binding ? digest(binding) : null);
    }
    response.once('finish', () =>
      options.logger?.event(
        { event: 'web_request', operation, status: response.statusCode, ...(reason && { reason }) },
        'info',
      ),
    );
    try {
      if (request.method === 'POST' && request.headers.origin !== config.origin)
        return reply(403, { error: 'wrong_origin' });
      if (operation === 'vk_start' && request.method === 'POST') {
        const started = beginVkId(config, store, clock());
        endBrowser();
        response.setHeader('Set-Cookie', [
          setCookie(flowCookie, started.binding, loginLifetime / 1000),
          setCookie(sessionCookie, '', 0),
        ]);
        return reply(200, { url: started.url });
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
        response.setHeader('Set-Cookie', [
          setCookie(sessionCookie, token, sessionLifetime / 1000),
          setCookie(flowCookie, '', 0),
        ]);
        return reply(200, { role: 'owner' });
      }
      if (operation === 'mini' && request.method === 'POST') {
        const body = await readBody(request);
        const token = await miniSession(config, store, body.launch, clock, request.signal);
        return reply(200, { token });
      }
      const auth = credential(request);
      if (
        (operation === 'owner' && request.method === 'GET') ||
        (operation === 'cabinet' && request.method === 'POST')
      ) {
        const user = auth && store.owner(auth.hash, auth.kind);
        if (!user) return reply(401, { error: 'sign_in_required' });
        if (!isInstallationOwner(user, config.ownerId)) return reply(403, { error: 'forbidden' });
        if (operation === 'cabinet') {
          const query = cabinetQuery(await readBody(request));
          if (!query) return reply(400, { error: 'invalid_request' });
          if (!options.cabinet)
            return reply(503, {
              error:
                'requestId' in query &&
                query.operation !== 'command_status' &&
                query.operation !== 'reset_status'
                  ? 'not_sent'
                  : 'unavailable',
            });
          if (store.owner(auth.hash, auth.kind) !== user)
            return reply(401, { error: 'sign_in_required' });
          const result = await options.cabinet(user, query, digest('cabinet-session:' + auth.hash));
          if (store.owner(auth.hash, auth.kind) !== user)
            return reply(401, { error: 'sign_in_required' });
          if (!result.ok)
            return reply(
              result.error === 'forbidden'
                ? 403
                : result.error === 'invalid_request'
                  ? 400
                  : result.error === 'stale_request'
                    ? 409
                    : 503,
              { error: result.error },
            );
          return reply(200, result.value);
        }
        return reply(200, { role: 'owner' });
      }
      if (operation === 'logout' && request.method === 'POST') {
        if (request.headers.authorization === undefined) {
          endBrowser();
          response.setHeader('Set-Cookie', [
            setCookie(sessionCookie, '', 0),
            setCookie(flowCookie, '', 0),
          ]);
        } else if (auth) store.revoke(auth.hash, auth.kind);
        return reply(204);
      }
      reply(404, { error: 'not_found' });
    } catch (error) {
      if (error instanceof WebError) {
        const body: WebReply = { error: error.reason };
        if (error.logReason === 'mini_issued_in_future') body.detail = 'server_clock';
        return reply(error.status, body, error.logReason);
      }
      reply(503, { error: 'unavailable' });
    }
  });
}
