import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';

/** Не записываем второй ответ поверх уже отправленных заголовков. */
export function requestListener(
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): RequestListener {
  return (req, res) => {
    handle(req, res).catch(() => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) res.destroy();
      else {
        res.writeHead(500, { 'Cache-Control': 'no-store' });
        res.end();
      }
    });
  };
}
