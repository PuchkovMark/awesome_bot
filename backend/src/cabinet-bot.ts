import { memberUpdate } from '../../src/contracts/cabinet-participants';
import { refreshProtocol } from '../../src/contracts/cabinet-refresh';
import { readsReminders } from '../../src/contracts/cabinet-reminders';
import { ownerControl, controlWrite, controlRead } from '../../src/contracts/cabinet-controls';
import { compatibleReply } from './cabinet-response';
import { request } from 'node:http';
import { lstat } from 'node:fs/promises';
import {
  cabinetProtocol,
  budgetWriteProtocol,
  cabinetRemindersProtocol,
  cabinetControlsProtocol,
  cabinetOwnerControlsProtocol,
  cabinetReadinessPath,
  type CabinetReadiness,
  changesCabinet,
  type CabinetCall,
} from '../../src/contracts/cabinet-bot';

async function identity(path: string) {
  try {
    const s = await lstat(path, { bigint: true });
    if (s.isSocket()) return [s.dev, s.ino, s.ctimeNs].join('/');
  } catch {
    /* Нет доступа к сокету. */
  }
}
function probe(
  socketPath: string,
  controls?: 'owner' | 'local',
  reminders = false,
  refresh = false,
  budgetWrite = false,
): Promise<CabinetReadiness> {
  return new Promise((resolve) => {
    const req = request(
      { socketPath, agent: false, path: cabinetReadinessPath, method: 'GET' },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (b: Buffer) => {
          size += b.length;
          if (size > 512) {
            resolve('incompatible');
            req.destroy();
          } else chunks.push(b);
        });
        res.once('error', () => resolve('unavailable'));
        res.once('end', () => {
          try {
            const value = JSON.parse(Buffer.concat(chunks).toString());
            if (
              res.statusCode === 200 &&
              value?.protocol === cabinetProtocol &&
              (!controls || value.controls === cabinetControlsProtocol) &&
              (controls !== 'owner' || value.ownerControls === cabinetOwnerControlsProtocol) &&
              (!reminders || value.reminders === cabinetRemindersProtocol) &&
              (!refresh || value.refresh === refreshProtocol) &&
              (!budgetWrite || value.budgetWrite === budgetWriteProtocol) &&
              value.ready === true
            )
              return resolve('ready');
            if (
              res.statusCode === 200 &&
              value?.ok === false &&
              value.error === 'invalid_request' &&
              !('protocol' in value)
            )
              return resolve('unknown');
          } catch {
            /* Отвечает другой обработчик. */
          }
          resolve('incompatible');
        });
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      resolve('unavailable');
    }, 1000);
    req.once('close', () => clearTimeout(timer));
    req.once('error', () => resolve('unavailable'));
    req.end();
  });
}
export function cabinetBotClient(socketPath: string) {
  let known: string | undefined;
  let invalidation = 0;
  function forget() {
    known = undefined;
    invalidation++;
  }
  let checking: Promise<CabinetReadiness> | undefined;
  async function check(): Promise<CabinetReadiness> {
    const key = await identity(socketPath);
    if (known && key !== known) forget();
    if (!key) return 'unavailable';
    const state = await probe(socketPath);
    if (key !== (await identity(socketPath))) return 'unavailable';
    if (state === 'unknown' && key === known) return 'compatible';
    if (state === 'incompatible' || state === 'unavailable') forget();
    return state;
  }
  function readiness() {
    checking ??= check().finally(() => {
      checking = undefined;
    });
    return checking;
  }
  const send: CabinetCall = (actor, query, binding, signal) =>
    new Promise((resolve) => {
      let connected = false;
      const changing = changesCabinet(query);
      const unavailable = () =>
        resolve({
          ok: false,
          error: changing ? (connected ? 'outcome_unknown' : 'not_sent') : 'unavailable',
        });
      const req = request(
        {
          socketPath,
          ...(signal && { signal }),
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
            if (
              bytes > (query.operation === 'member_image' && !query.preview ? 2800000 : 512 * 1024)
            ) {
              req.destroy();
              unavailable();
            } else chunks.push(part);
          });
          res.on('error', unavailable);
          res.on('end', () => {
            try {
              const result = JSON.parse(Buffer.concat(chunks).toString()) as unknown;
              if (res.statusCode === 200 && compatibleReply(query, result)) resolve(result);
              else unavailable();
            } catch {
              unavailable();
            }
          });
        },
      );
      const timeout = setTimeout(
        () => {
          req.destroy();
          unavailable();
        },
        query.operation === 'watch' || controlRead(query.operation) || controlWrite(query.operation)
          ? 20_000
          : 4000,
      );
      req.once('socket', (socket) =>
        socket.once('connect', () => {
          connected = true;
        }),
      );
      req.on('close', () => clearTimeout(timeout));
      req.on('error', unavailable);
      req.end(JSON.stringify({ actor, ...query, binding }));
    });

  const call: CabinetCall = async (actor, query, binding, signal) => {
    const budgetWrite = query.operation === 'set_budget';
    if (budgetWrite && query.expected === undefined) return { ok: false, error: 'not_sent' };
    const owner = ownerControl(query.operation);
    const reminders =
      readsReminders(query.operation) ||
      ('action' in query && query.action.kind === 'cancelReminder') ||
      ('withResult' in query && query.withResult === true);
    const refresh =
      query.operation === 'panel_metrics' ||
      memberUpdate(query.operation) ||
      (query.operation === 'watch' && !!query.topic);
    if (owner || controlWrite(query.operation) || reminders || refresh || budgetWrite) {
      const key = await identity(socketPath);
      if (
        !key ||
        (await probe(
          socketPath,
          owner ? 'owner' : refresh || budgetWrite ? undefined : 'local',
          reminders,
          refresh,
          budgetWrite,
        )) !== 'ready' ||
        key !== (await identity(socketPath)) ||
        signal?.aborted
      )
        return { ok: false, error: changesCabinet(query) ? 'not_sent' : 'unavailable' };
    } else if (changesCabinet(query)) {
      const state = await readiness();
      if (state !== 'ready' && state !== 'compatible') return { ok: false, error: 'not_sent' };
    }
    const list = query.operation === 'chats' || query.operation === 'member_chats';
    const before = list ? await identity(socketPath) : undefined;
    const version = invalidation;
    const result = await send(actor, query, binding, signal);
    if (before && before === (await identity(socketPath))) {
      // Запоздалая страница не может вернуть допуск после ошибочной.
      if (!result.ok && result.error === 'unavailable') forget();
      else if (result.ok && version === invalidation) known = before;
    }
    return result;
  };
  return Object.assign(call, { readiness });
}
