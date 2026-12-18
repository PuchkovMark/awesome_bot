import { expect, test, vi } from 'vitest';
import { webFixture } from './helpers/web-cabinet';
import { digest } from '../backend/src/session';

test('VK ID связывает браузер, код и реальный профиль текущего пользователя VK API', async () => {
  let profile: number | null = 17;
  let badExchange = false;
  let state = '';
  let challenge = '';
  const upstream = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const fields = init!.body as URLSearchParams;
    if (String(input).endsWith('/oauth2/auth')) {
      expect(fields.get('device_id')).toBe('device');
      expect(fields.get('redirect_uri')).toBe('http://localhost');
      expect(digest(fields.get('code_verifier')!)).toBe(challenge);
      return Response.json({
        access_token: 'current-token',
        user_id: 7654321,
        state: badExchange ? 'incorrect' : state,
      });
    }
    expect(String(input)).toBe('https://api.vk.ru/method/users.get');
    expect(fields.has('user_ids')).toBe(false);
    expect(fields.get('access_token')).toBe('current-token');
    return Response.json(profile ? { response: [{ id: profile }] } : { error: { error_code: 5 } });
  });
  let now = Date.now();
  const clock = () => now;
  const f = await webFixture({ fetcher: upstream, clock }, clock);
  try {
    async function start(cookie = '') {
      const r = await fetch(f.base + '/api/auth/vk-id/start', {
        method: 'POST',
        headers: { origin: f.config.origin, cookie },
      });
      const result = (await r.json()) as { url: string };
      const url = new URL(result.url);
      expect(url.origin).toBe('https://id.vk.ru');
      expect(url.searchParams.get('redirect_uri')).toBe('http://localhost');
      state = url.searchParams.get('state')!;
      challenge = url.searchParams.get('code_challenge')!;
      return r.headers.get('set-cookie')!.split(';')[0]!;
    }
    function complete(cookie: string, selectedState = state) {
      return fetch(f.base + '/api/auth/vk-id/finish', {
        method: 'POST',
        headers: { origin: f.config.origin, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          code: 'code',
          device_id: 'device',
          state: selectedState,
          user_id: 17,
        }),
      });
    }
    const a = await start();
    expect((await complete('')).status).toBe(401);
    expect((await complete(a, 'invalid')).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
    const success = await complete(a);
    expect(success.status).toBe(200);
    const cookie = success.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(
      await (
        await fetch(f.base + '/api/owner', { headers: { cookie: cookie.split(';')[0]! } })
      ).json(),
    ).toEqual({ role: 'owner' });
    expect((await complete(a)).status).toBe(401);
    profile = 18;
    const previousSession = cookie.split(';')[0]!;
    const b = await start(previousSession);
    expect((await complete(b)).status).toBe(403);
    expect(
      (await fetch(f.base + '/api/owner', { headers: { cookie: previousSession } })).status,
    ).toBe(401);
    profile = null;
    const c = await start();
    expect((await complete(c)).status).toBe(503);
    badExchange = true;
    const d = await start();
    expect((await complete(d)).status).toBe(401);
    const e = await start();
    now += 300_000;
    expect((await complete(e)).status).toBe(401);
    const pending = await start();
    expect(
      (
        await fetch(f.base + '/api/logout', {
          method: 'POST',
          headers: { origin: f.config.origin, cookie: pending },
        })
      ).status,
    ).toBe(204);
    const calls = upstream.mock.calls.length;
    expect((await complete(pending)).status).toBe(401);
    expect(upstream).toHaveBeenCalledTimes(calls);
  } finally {
    await f.close();
  }
});
