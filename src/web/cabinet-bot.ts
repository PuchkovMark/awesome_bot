import { request } from 'node:http';
import type { CabinetCall, CabinetResult } from '../contracts/cabinet-bot';

export function cabinetBotClient(socketPath: string): CabinetCall {
  return (actor, query) =>
    new Promise((resolve) => {
      const unavailable = () => resolve({ ok: false, error: 'unavailable' });
      const req = request(
        {
          socketPath,
          path: '/v1/cabinet',
          method: 'POST',
          agent: false,
          headers: { 'Content-Type': 'application/json' },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on('data', (part: Buffer) => {
            bytes += part.length;
            if (bytes > 512 * 1024) {
              req.destroy();
              unavailable();
            } else chunks.push(part);
          });
          res.on('error', unavailable);
          res.on('end', () => {
            try {
              const result = JSON.parse(Buffer.concat(chunks).toString()) as CabinetResult;
              if (res.statusCode === 200 && (result?.ok === true || result?.ok === false))
                resolve(result);
              else unavailable();
            } catch {
              unavailable();
            }
          });
        },
      );
      const timeout = setTimeout(() => {
        req.destroy();
        unavailable();
      }, 4000);
      req.on('close', () => clearTimeout(timeout));
      req.on('error', unavailable);
      req.end(JSON.stringify({ actor, ...query }));
    });
}
