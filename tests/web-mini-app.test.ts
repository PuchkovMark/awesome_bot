import { expect, test } from 'vitest';
import { createLogger } from '../src/logger/index';
import { signedTestLaunch, webFixture } from './helpers/web-cabinet';
import { issueSession, loginLifetime, sessionCookie } from '../backend/src/session';
import { miniSession } from '../backend/src/vk-mini-app';

const now = 1_800_000_000_000;
type Fixture = Awaited<ReturnType<typeof webFixture>>;

function exchange(f: Fixture, launch: string, cookie = '') {
  return fetch(f.base + '/api/auth/mini', {
    method: 'POST',
    headers: { origin: f.config.origin, 'content-type': 'application/json', cookie },
    body: JSON.stringify({ launch }),
  });
}

test('мини-приложение проверяет подписанный запуск и профиль, даже если у браузера есть сессия владельца', async () => {
  const f = await webFixture({ clock: () => now }, () => now);
  try {
    const browser = issueSession('vk:17', 'browser', now);
    f.store.begin('state', 'browser', 'proof', now + 60_000);
    f.store.finishBrowser('state', 'browser', browser.record);
    const cookie = sessionCookie + '=' + browser.token;
    const other = await exchange(
      f,
      signedTestLaunch(now, { vk_user_id: '18', vk_viewer_group_role: 'admin' }),
      cookie,
    );
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: 'forbidden' });
    const launch = signedTestLaunch(now);
    const reordered = new URLSearchParams([...new URLSearchParams(launch)].reverse()).toString();
    const pair = await Promise.all([exchange(f, launch), exchange(f, reordered)]);
    expect(pair.map((response) => response.status).sort()).toEqual([200, 401]);
    const success = pair.find((response) => response.ok)!;
    expect(success.headers.has('set-cookie')).toBe(false);
    const { token } = (await success.json()) as { token: string };
    const headers = { authorization: 'Bearer ' + token };
    const read = () => fetch(f.base + '/api/owner', { headers });
    expect(await (await read()).json()).toEqual({ role: 'owner' });
    const logout = () =>
      fetch(f.base + '/api/logout', {
        method: 'POST',
        headers: { ...headers, cookie, origin: f.config.origin },
      });
    const ended = await logout();
    expect(ended.status).toBe(204);
    expect(ended.headers.has('set-cookie')).toBe(false);
    expect((await logout()).status).toBe(204);
    expect((await read()).status).toBe(401);
    expect((await exchange(f, launch)).status).toBe(401);
    expect((await fetch(f.base + '/api/owner', { headers: { cookie } })).status).toBe(200);
  } finally {
    await f.close();
  }
});

test('мини-приложение отклоняет неверные подписи, двусмысленные параметры, чужое приложение и несвежий запуск', async () => {
  const reasons: string[] = [];
  const logger = createLogger({
    destination: { write: (line: string) => reasons.push(JSON.parse(line).reason) },
  });
  const f = await webFixture({ clock: () => now, logger });
  try {
    const valid = signedTestLaunch(now);
    const sign = new URLSearchParams(valid).get('sign')!;
    const cases = [
      [valid.replace('vk_user_id=17', 'vk_user_id=18'), 'mini_signature_mismatch'],
      [valid.replace(sign, sign + '%0A'), 'invalid_launch'],
      [valid + '&sign=' + sign, 'invalid_launch'],
      [valid + '&vk_user_id=17', 'invalid_launch'],
      [valid.replace('sign=', 'unsigned='), 'invalid_launch'],
      [signedTestLaunch(now, { vk_app_id: '43' }), 'mini_app_mismatch'],
      [signedTestLaunch(now, { vk_user_id: '0' }), 'invalid_launch'],
      [signedTestLaunch(now, { vk_user_id: '17\n' }), 'invalid_launch'],
      [signedTestLaunch(now - 300_000), 'mini_expired'],
      [signedTestLaunch(now + 1_000, { vk_user_id: '18' }), 'invalid_launch'],
      [signedTestLaunch(now + 11_000), 'mini_issued_in_future'],
    ] as const;
    for (const [invalid, logReason] of cases) {
      const response = await exchange(f, invalid);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: 'invalid_launch',
        ...(logReason === 'mini_issued_in_future' && { detail: 'server_clock' }),
      });
      expect(reasons.at(-1)).toBe(logReason);
    }
  } finally {
    await f.close();
  }
});

test('подписанный запуск владельца выдаёт одну сессию после наступления его времени на сервере', async () => {
  let serverNow = now - 25;
  const clock = () => serverNow;
  const f = await webFixture({ clock });
  const launch = signedTestLaunch(now);
  const redeem = (signal = new AbortController().signal) =>
    miniSession(f.config, f.store, launch, clock, signal);
  try {
    // Часы могут остаться позади даже после срабатывания таймера.
    await expect(redeem()).rejects.toMatchObject({
      status: 401,
      logReason: 'mini_issued_in_future',
    });
    const cancelled = new AbortController();
    const closing = redeem(cancelled.signal);
    cancelled.abort();
    await expect(closing).rejects.toMatchObject({ name: 'AbortError' });
    const expiring = redeem();
    serverNow = now + loginLifetime;
    await expect(expiring).rejects.toMatchObject({ status: 401, logReason: 'mini_expired' });
    serverNow = now - 25;
    const concurrent = [redeem(), redeem()];
    serverNow = now;
    const outcomes = await Promise.allSettled(concurrent);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes).toContainEqual(
      expect.objectContaining({
        status: 'rejected',
        reason: expect.objectContaining({ status: 401, logReason: 'mini_already_used' }),
      }),
    );
  } finally {
    await f.close();
  }
});

test('вход при коротком расхождении часов завершается одним HTTP-обменом из Mini Apps', async () => {
  let startedAt = performance.now();
  const clock = () => now - 150 + Math.floor(performance.now() - startedAt);
  const f = await webFixture({ clock });
  try {
    startedAt = performance.now();
    const response = await exchange(f, signedTestLaunch(now));
    expect(response.status).toBe(200);
    expect(clock()).toBeGreaterThanOrEqual(now);
    const { token } = (await response.json()) as { token: string };
    const owner = await fetch(f.base + '/api/owner', {
      headers: { authorization: 'Bearer ' + token },
    });
    expect(await owner.json()).toEqual({ role: 'owner' });
  } finally {
    await f.close();
  }
});
