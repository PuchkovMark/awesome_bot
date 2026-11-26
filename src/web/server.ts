import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { SafeLogger, LogEvent } from '../logger/types';

export type WebOperation = Extract<LogEvent, { event: 'web_request' }>['operation'];

export function reply(response: ServerResponse, status: number, body?: object) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(body && JSON.stringify(body));
}

export function createWebServer(logger?: SafeLogger) {
  return createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const path = request.url?.split('?', 1)[0];
    const operation: WebOperation = path === '/api/owner' ? 'owner' : 'unknown';
    response.once('finish', () =>
      logger?.event({ event: 'web_request', operation, status: response.statusCode }, 'info'),
    );
    if (operation === 'owner' && request.method === 'GET')
      return reply(response, 401, { error: 'sign_in_required' });
    reply(response, 404, { error: 'not_found' });
  });
}
