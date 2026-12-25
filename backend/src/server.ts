import { isMemberUpdate } from '../../src/contracts/cabinet-participants';
import { controlWrite } from '../../src/contracts/cabinet-controls';
import { requestListener } from '../../src/http/request-listener';
import {
  cabinetQuery,
  type CabinetReadiness,
  changesCabinet,
  type CabinetCall,
  type CabinetValue,
} from '../../src/contracts/cabinet-bot';
import type { UserId } from '../../src/contracts/identifiers';
import { createServer } from 'node:http';
import type { WebConfig } from './config';
import { isInstallationOwner } from '../../src/core/authorization/policy';
import type { SafeLogger, LogEvent, WebFailureReason } from '../../src/logger/types';
import type { WebAuthStore } from './web-auth-store';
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
import { readBody, WebError } from '../../src/http/json-body';
import { beginVkId, finishVkId } from './vk-id';
import { miniSession } from './vk-mini-app';
import type { CabinetSite } from './site';
import { miniTransportPage } from './mini-transport';

export type WebOperation = Extract<LogEvent, { event: 'web_request' }>['operation'];
const routes = new Map<string, WebOperation>([
  ['/api/access', 'access'],
  ['/api/owner', 'owner'],
  ['/api/cabinet', 'cabinet'],
  ['/api/logout', 'logout'],
  ['/api/auth/vk-id/start', 'vk_start'],
  ['/api/auth/vk-id/finish', 'vk_return'],
  ['/api/auth/mini', 'mini'],
]);

type WebReply =
  | CabinetValue
  | { role: 'owner' | 'local' }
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
    cabinet?: CabinetCall & { readiness?: () => Promise<CabinetReadiness> };
  } = {},
) {
  let last: CabinetReadiness | undefined;
  const pending = new Map<string, Set<AbortController>>();
  function withdraw(hash: string) {
    for (const request of pending.get(hash) ?? []) request.abort();
    pending.delete(hash);
  }
  const clock = options.clock ?? Date.now;
  async function allowLocal(user: UserId) {
    if (!options.cabinet) return false;
    const result = await options.cabinet(user, { operation: 'member_chats' });
    if (!result.ok) {
      if (result.error === 'forbidden') return false;
      throw new WebError(503, 'unavailable');
    }
    return 'chats' in result.value && result.value.chats.length > 0;
  }
  return createServer(
    requestListener(async (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      const path = request.url?.split('?', 1)[0];
      if (
        (path === '/healthz' || path === '/readyz') &&
        (request.method === 'GET' || request.method === 'HEAD')
      ) {
        let ok = true;
        if (path === '/readyz') {
          const state =
            (await options.cabinet?.readiness?.().catch(() => 'unavailable' as const)) ??
            'unavailable';
          ok = state === 'ready' || state === 'compatible';
          if (last !== state) {
            last = state;
            options.logger?.event({ event: 'cabinet_readiness', state }, ok ? 'info' : 'warn');
          }
        }
        response.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
        response.end(request.method === 'HEAD' ? undefined : JSON.stringify({ ok }));
        return;
      }
      const hostingOrigins = [config.miniOrigin, config.miniDevOrigin].filter(
        (origin): origin is string => !!origin,
      );
      if (path === '/mini/transport' && request.method === 'GET' && hostingOrigins.length) {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
        );
        response.end(miniTransportPage(hostingOrigins));
        return;
      }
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
        if (token) withdraw(digest(token));
        if (token || binding)
          store.endBrowser(token ? digest(token) : null, binding ? digest(binding) : null);
      }
      response.once('finish', () =>
        options.logger?.event(
          {
            event: 'web_request',
            operation,
            status: response.statusCode,
            ...(reason && { reason }),
          },
          'info',
        ),
      );
      try {
        const origin = request.headers.origin;
        const hosted = !!origin && origin !== config.origin && hostingOrigins.includes(origin);
        if (origin && origin !== config.origin && !hosted)
          return reply(403, { error: 'wrong_origin' });
        if (hosted) {
          if (
            !['mini', 'access', 'owner', 'cabinet', 'logout'].includes(operation) ||
            request.headers.cookie
          )
            return reply(403, { error: 'wrong_origin' });
          response.setHeader('Vary', 'Origin');
          response.setHeader('Access-Control-Allow-Origin', origin);
          if (request.method === 'OPTIONS') {
            response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            response.setHeader(
              'Access-Control-Allow-Headers',
              'Authorization, Content-Type, tuna-skip-browser-warning',
            );
            response.writeHead(204);
            response.end();
            return;
          }
          if (operation !== 'mini' && !request.headers.authorization)
            return reply(401, { error: 'sign_in_required' });
        }
        if (request.method === 'POST' && !hosted && origin !== config.origin)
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
          const { token, role } = await finishVkId(
            config,
            store,
            readCookie(request, flowCookie),
            await readBody(request),
            options.fetcher ?? fetch,
            clock,
            allowLocal,
          );
          response.setHeader('Set-Cookie', [
            setCookie(sessionCookie, token, sessionLifetime / 1000),
            setCookie(flowCookie, '', 0),
          ]);
          return reply(200, { role });
        }
        if (operation === 'mini' && request.method === 'POST') {
          const body = await readBody(request);
          const token = await miniSession(
            config,
            store,
            body.launch,
            clock,
            request.signal,
            allowLocal,
          );
          return reply(200, { token });
        }
        const auth = credential(request);
        if (
          ((operation === 'owner' || operation === 'access') && request.method === 'GET') ||
          (operation === 'cabinet' && request.method === 'POST')
        ) {
          const user = auth && store.owner(auth.hash, auth.kind);
          if (!user) return reply(401, { error: 'sign_in_required' });
          const owner = isInstallationOwner(user, config.ownerId);
          if (!owner && operation === 'owner') return reply(403, { error: 'forbidden' });
          if (operation === 'cabinet') {
            const query = cabinetQuery(await readBody(request));
            if (!query) return reply(400, { error: 'invalid_request' });
            if (
              !owner &&
              query.operation !== 'member_chats' &&
              query.operation !== 'local_prepare' &&
              query.operation !== 'local_change' &&
              query.operation !== 'local_receipt' &&
              query.operation !== 'local_controls' &&
              query.operation !== 'local_chat' &&
              query.operation !== 'local_report' &&
              !(
                (query.operation === 'members' ||
                  query.operation === 'panel_metrics' ||
                  isMemberUpdate(query) ||
                  query.operation === 'member_card' ||
                  query.operation === 'member_image' ||
                  query.operation === 'watch' ||
                  query.operation === 'my_reminders' ||
                  query.operation === 'group_reminders') &&
                query.view === 'local'
              )
            )
              return reply(403, { error: 'forbidden' });
            if (!options.cabinet)
              return reply(503, {
                error: changesCabinet(query) ? 'not_sent' : 'unavailable',
              });
            if (store.owner(auth.hash, auth.kind) !== user)
              return reply(401, { error: 'sign_in_required' });
            const disconnect = new AbortController();
            const abort = () => disconnect.abort();
            const control = controlWrite(query.operation);
            const personal =
              isMemberUpdate(query) ||
              query.operation === 'member_card' ||
              query.operation === 'member_image';
            if (query.operation === 'watch' || control || personal) {
              response.once('close', abort);
              if (response.destroyed) abort();
            }
            const requests = pending.get(auth.hash) ?? new Set<AbortController>();
            if (control || personal || (query.operation === 'watch' && query.guard)) {
              requests.add(disconnect);
              pending.set(auth.hash, requests);
            }
            const sessionCheck =
              control || personal
                ? setInterval(() => {
                    try {
                      if (store.owner(auth.hash, auth.kind) !== user) abort();
                    } catch {
                      abort();
                    }
                  }, 200)
                : undefined;
            const result = await options
              .cabinet(user, query, digest('cabinet-session:' + auth.hash), disconnect.signal)
              .finally(() => {
                clearInterval(sessionCheck);
                requests.delete(disconnect);
                if (!requests.size && pending.get(auth.hash) === requests)
                  pending.delete(auth.hash);
                response.off('close', abort);
              });
            if (response.destroyed) return;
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
          if (!owner && !(await allowLocal(user))) return reply(403, { error: 'forbidden' });
          if (store.owner(auth.hash, auth.kind) !== user)
            return reply(401, { error: 'sign_in_required' });
          return reply(200, { role: owner ? 'owner' : 'local' });
        }
        if (operation === 'logout' && request.method === 'POST') {
          if (request.headers.authorization === undefined) {
            endBrowser();
            response.setHeader('Set-Cookie', [
              setCookie(sessionCookie, '', 0),
              setCookie(flowCookie, '', 0),
            ]);
          } else if (auth) {
            withdraw(auth.hash);
            store.revoke(auth.hash, auth.kind);
          }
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
    }),
  );
}
