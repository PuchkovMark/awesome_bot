import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, test } from 'vitest';
import type { ServiceHandler } from '../src/contracts/bot-service';
import {
  fixture,
  peer,
  chat,
  mention,
  answer,
  until,
} from './helpers/application-response-fixture';
import { socketCall, supervisorFixture } from './helpers/bot-service';

const privateDir = process.env.OWNER_ACCEPTANCE_PRIVATE;
const publicDir = process.env.OWNER_ACCEPTANCE_PUBLIC;
const version = process.env.OWNER_ACCEPTANCE_REVISION;

test.runIf(privateDir && publicDir && version)(
  'один Gateway и приватный SSH-клиент обслуживают изолированный VK',
  async () => {
    const work = privateDir!;
    const internal = (name: string) => join(work, name);
    const endpoints = {
      public: join(publicDir!, 'acceptance.sock'),
      private: internal('operator.sock'),
      revision: version!,
    };
    let handler: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
    const app = await fixture({
      bindService(fn) {
        handler = fn;
        return () => {};
      },
      startAt: Date.now(),
    });
    const sock = await supervisorFixture(2500, true, endpoints);
    const wallMillis = () => Number(process.hrtime.bigint() / 1000000n);
    const wall = process.hrtime.bigint();
    const tick = setInterval(
      () => app.at(Number((process.hrtime.bigint() - wall) / 1000000n)),
      1000,
    );
    const marker = 'file118-' + randomUUID();
    const publicReplies: string[] = [];
    let stopped = false;
    try {
      await app.journaled(app.submit(marker, 73));
      app.setMembers([73, 41, 57]);
      await app.storage.authorization.transaction(app.scope, (tx) =>
        tx.grant({ userId: 'vk:57', basis: 'creator', grantedAt: app.start, grantedBy: null }),
      );
      await sock.attach(async (req) => {
        const reply = await handler(req);
        if (!req.operation.startsWith('operator_')) publicReplies.push(JSON.stringify(reply));
        return reply;
      });
      const status = await sock.call({ operation: 'status' });
      expect(status).toMatchObject({
        ok: true,
        value: { version, state: 'running', instance: expect.any(String) },
      });
      expect(await socketCall(endpoints.private, { operation: 'status' })).toEqual(status);
      await writeFile(
        internal('ready.json'),
        JSON.stringify({
          instance: (status.value as { instance: string }).instance,
          version,
          chatId: chat,
          generation: app.scope.generation,
        }),
        { mode: 0o600 },
      );
      const deadline = wallMillis() + 40 * 60_000;
      while (!existsSync(internal('restored')) && wallMillis() < deadline) await wait(250);
      expect(existsSync(internal('restored'))).toBe(true);
      const receipt = () =>
        app.db
          .prepare("SELECT count(*) FROM personal_exports WHERE delivered=1 AND event LIKE 'tui/%'")
          .pluck()
          .get();
      const outcome = () =>
        app.db
          .prepare(
            "SELECT state,json_extract(result,'$.error') AS error,json_extract(result,'$.value.state') AS decision FROM owner_command_requests WHERE request_key='check118-revoke'",
          )
          .get() as { state: string; error: string | null; decision: string | null } | undefined;
      while (
        (receipt() !== 1 ||
          !['cancelled', 'done', 'stale', 'expired'].includes(outcome()?.state ?? '')) &&
        wallMillis() < deadline
      )
        await wait(250);
      expect(receipt()).toBe(1);
      expect(outcome()).toMatchObject({ state: 'done', error: null });
      const reason = app.db
        .prepare('SELECT reason FROM bot_admin_revocation_audit WHERE chat_id=? AND user_id=?')
        .pluck()
        .get(chat, 'vk:57');
      expect(typeof reason === 'string' && reason.trim().length > 0).toBe(true);
      expect(publicReplies.some((s) => s.includes(marker) || s.includes(String(reason)))).toBe(
        false,
      );
      await writeFile(internal('private-markers.json'), JSON.stringify([marker, reason]), {
        mode: 0o600,
      });
      await sock.close();
      stopped = true;
      for (const [destination, query, expected] of [
        [73, 'Контроль лички 118', answer.text],
        [73, '/Показать расход', 'Расход'],
        [peer, mention + ' 118', answer.text],
      ] as const) {
        const before = app.sends.length;
        app.submit(query, 73, undefined, destination);
        await until(() =>
          expect(
            app.sends
              .slice(before)
              .some(
                (r) =>
                  r.peer_id === destination &&
                  r.text.toLowerCase().includes(expected.toLowerCase()),
              ),
          ).toBe(true),
        );
        expect(app.sends.slice(before).filter((r) => r.peer_id === destination)).toHaveLength(1);
      }
      await writeFile(internal('finished'), 'ok', { mode: 0o600 });
    } finally {
      clearInterval(tick);
      if (!stopped) await sock.close();
      await app.close();
    }
  },
  45 * 60_000,
);
