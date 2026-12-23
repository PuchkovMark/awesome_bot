import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { fixture, mention } from './helpers/application-response-fixture';
import { issueSession, sessionCookie } from '../backend/src/session';
import { openWebAuthStore } from '../backend/src/web-auth-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import type {
  CabinetQuery,
  CabinetChats,
  CabinetDiagnostics,
  ResetCard,
} from '../src/contracts/cabinet-bot';
import type { CabinetReport } from '../src/contracts/cabinet-reports';

const image = process.env.CABINET_ACCEPTANCE_IMAGE;
afterEach(() => vi.unstubAllEnvs());
test.skipIf(!image)(
  'собранный кабинет управляет тестовым VK-ботом через свой сокет с обеих сессий',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cabinet-container-'));
    const bus = join(dir, 'ipc'),
      sessions = join(dir, 'sessions');
    await mkdir(bus);
    await mkdir(sessions);
    const socket = join(bus, 'cabinet.sock');
    vi.stubEnv('BOT_CABINET_SOCKET', socket);
    const startAt = Date.now();
    const app = await fixture({
      startAt,
      greetings: { members: [41, 42] },
      profileNotice: 'Профили беседы.',
    });
    const auth = await openWebAuthStore(join(sessions, 'auth.sqlite'));
    const owner = 'vk:73';
    const browser = issueSession(owner, 'browser', startAt),
      mini = issueSession(owner, 'mini', startAt);
    auth.begin('state', 'binding', 'challenge', startAt + 60_000);
    auth.finishBrowser('state', 'binding', browser.record);
    auth.finishMini('fixture-only', startAt + 60_000, mini.record);
    const cookie = { cookie: sessionCookie + '=' + browser.token },
      bearer = { authorization: 'Bearer ' + mini.token };
    const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
    let container: string | undefined;
    try {
      const origin = 'http://localhost:56789';
      container = docker(
        'run',
        '--rm',
        '-d',
        '--user',
        process.getuid!() + ':' + process.getgid!(),
        '--cap-drop',
        'ALL',
        '--read-only',
        '--tmpfs',
        '/tmp',
        '-v',
        bus + ':/run/awesome-cabinet-bot:ro',
        '-v',
        sessions + ':/sessions',
        '-p',
        '127.0.0.1::5174',
        '-e',
        'WEB_ORIGIN=' + origin,
        '-e',
        'BOT_OWNER_ID=' + owner,
        '-e',
        'CABINET_DATA_DIR=/sessions',
        '-e',
        'WEB_AUTH_DATABASE_PATH=/sessions/auth.sqlite',
        '-e',
        'BOT_CABINET_SOCKET=/run/awesome-cabinet-bot/cabinet.sock',
        // Здесь проверяем сайт и сокет с готовой БД сессий. Полный запуск с инициализацией проверяет стенд Compose.
        '--entrypoint',
        'node',
        image!,
        'cabinet-api/cli.js',
        '--serve-site',
      );
      const base = 'http://127.0.0.1:' + docker('port', container, '5174/tcp').split(':').at(-1);
      await vi.waitFor(async () => expect((await fetch(base)).ok).toBe(true), {
        timeout: 10_000,
        interval: 120,
      });
      const call = (credential: Record<string, string>, query: CabinetQuery) =>
        fetch(base + '/api/cabinet', {
          method: 'POST',
          headers: { ...credential, 'content-type': 'application/json', origin },
          body: JSON.stringify(query),
        });
      const target = { chatId: app.scope.chatId, generation: app.scope.generation };
      const id = app.submit(mention + ' скажи одно слово');
      await app.trace(id);
      const member = {
        operation: 'member_card',
        ...target,
        period: 'year',
        offset: 0,
        user: 'vk:41',
        view: 'owner',
      } as const;
      expect((await call({}, member)).ok).toBe(false);
      for (const auth of [cookie, bearer]) {
        const detail = await call(auth, member);
        expect(detail.status).toBe(200);
        expect(detail.headers.get('cache-control')).toContain('no-store');
        expect(await detail.json()).toMatchObject({
          user: 'vk:41',
          activity: { user: 'vk:41', messages: 1, requests: 1 },
          gallery: { items: [] },
        });
        expect((await call(auth, { ...member, generation: target.generation + 1 })).ok).toBe(false);
        expect((await call(auth, { ...member, user: 'vk:99999' })).ok).toBe(false);
        const list = (await (await call(auth, { operation: 'chats' })).json()) as CabinetChats;
        expect(list.chats).toContainEqual(expect.objectContaining(target));
        const card = (await (
          await call(auth, { operation: 'diagnostics', ...target })
        ).json()) as CabinetDiagnostics;
        expect(card.delivered).toMatchObject({ delivery: 'delivered' });
        expect(card.delivered).not.toHaveProperty('text');
        for (const period of ['today', 'week', 'month', 'year'] as const) {
          const r = (await (
            await call(auth, { operation: 'report', ...target, period })
          ).json()) as CabinetReport;
          expect(r.total).toMatchObject({ requests: '1', delivered: '1' });
          expect(r.split.generator.attempts).toBe('0');
        }
      }
      expect(
        (
          await call(cookie, {
            operation: 'set_chat_mode',
            ...target,
            mode: 'silent',
            requestId: 'mode',
          })
        ).ok,
      ).toBe(true);
      expect(await (await call(bearer, { operation: 'settings', ...target })).json()).toMatchObject(
        { mode: 'silent' },
      );
      expect(
        (
          await call(bearer, {
            operation: 'set_budget',
            ...target,
            field: 'initiative',
            value: 0,
            requestId: 'limit',
          })
        ).ok,
      ).toBe(true);
      expect(await (await call(cookie, { operation: 'budget', ...target })).json()).toMatchObject({
        initiative: { limit: '0', defaultLimit: '10000' },
        images: { limit: 30 },
      });
      for (const session of [cookie, bearer]) {
        for (const query of [
          { operation: 'my_reminders', view: 'owner' },
          { operation: 'group_reminders', view: 'owner', ...target },
        ] as const) {
          const schedule = await call(session, query);
          expect(schedule.status).toBe(200);
          expect(await schedule.json()).toEqual({ items: [] });
        }
      }
      const life = lifecycleBackend(app.storage);
      const pending = () => {
        life.apply(
          life.begin(target.chatId),
          { confidence: 'uncertain', bot: 'unknown' },
          'first_seen',
        );
        return life.pausedConnections('vk').find((r) => r.chatId === target.chatId)!;
      };
      let row = pending();
      expect(
        (
          await call(cookie, {
            operation: 'continue_chat',
            ...target,
            revision: row.revision,
            requestId: 'resume',
          })
        ).ok,
      ).toBe(true);
      row = pending();
      const card = { ...target, revision: row.revision, requestId: 'reset' };
      const prepared = (await (
        await call(bearer, { operation: 'prepare_reset', ...card })
      ).json()) as ResetCard;
      const ticket = prepared.ticket;
      expect((await call(cookie, { operation: 'confirm_reset', ...card, ticket })).status).toBe(
        409,
      );
      expect((await call(bearer, { operation: 'show_reset', ...card, ticket })).ok).toBe(true);
      expect((await call(bearer, { operation: 'confirm_reset', ...card, ticket })).ok).toBe(true);
      expect(
        await (await call(bearer, { operation: 'reset_status', ...card, ticket })).json(),
      ).toMatchObject({ state: 'confirmed' });
      expect((await call(cookie, { operation: 'report', ...target, period: 'today' })).status).toBe(
        409,
      );
      auth.revoke(mini.record.hash, 'mini');
      expect((await call(bearer, { operation: 'chats' })).status).toBe(401);
    } finally {
      try {
        if (container) docker('stop', '-t', '2', container);
      } finally {
        auth.close();
        await app.close();
        await rm(dir, { recursive: true, force: true });
      }
    }
  },
  60_000,
);
