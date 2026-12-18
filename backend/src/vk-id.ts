import type { WebConfig } from './config';
import type { UserId } from '../../src/contracts/identifiers';
import { isInstallationOwner } from '../../src/core/authorization/policy';
import type { WebAuthStore } from './web-auth-store';
import { WebError } from '../../src/http/json-body';
import { digest, issueSession, loginLifetime, randomToken } from './session';

const issuer = 'https://id.vk.ru';

export function beginVkId(config: WebConfig, store: WebAuthStore, now: number) {
  if (!config.vkClientId) throw new WebError(503, 'vk_id_not_configured');
  const state = randomToken();
  const binding = randomToken();
  const verifier = randomToken();
  const target = new URL('/authorize', issuer);
  target.search = new URLSearchParams({
    client_id: config.vkClientId,
    response_type: 'code',
    redirect_uri: config.vkRedirectUri,
    code_challenge_method: 's256',
    code_challenge: digest(verifier),
    state,
    scope: 'vkid.personal_info',
  }).toString();
  store.begin(digest(state), digest(binding), verifier, now + loginLifetime);
  return { url: target.href, binding };
}

async function postForm(fetcher: typeof fetch, url: string, fields: Record<string, string>) {
  const result = await fetcher(url, {
    method: 'POST',
    body: new URLSearchParams(fields),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!result.ok) throw new WebError(503, 'vk_unavailable');
  return (await result.json()) as Record<string, unknown>;
}

export async function finishVkId(
  config: WebConfig,
  store: WebAuthStore,
  binding: string | undefined,
  body: Record<string, unknown>,
  fetcher: typeof fetch,
  clock: () => number,
  allowLocal?: (user: UserId) => Promise<boolean>,
) {
  if (!config.vkClientId) throw new WebError(503, 'vk_id_not_configured');
  const { state, code, device_id: device } = body;
  if (
    !binding ||
    typeof state !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(state) ||
    typeof code !== 'string' ||
    !code ||
    typeof device !== 'string' ||
    !device
  )
    throw new WebError(401, 'invalid_login');
  const stateHash = digest(state),
    browserHash = digest(binding);
  const verifier = store.verifier(stateHash, browserHash);
  if (!verifier) throw new WebError(401, 'invalid_login');
  const tokens = await postForm(fetcher, issuer + '/oauth2/auth', {
    grant_type: 'authorization_code',
    code,
    state,
    device_id: device,
    code_verifier: verifier,
    client_id: config.vkClientId,
    redirect_uri: config.vkRedirectUri,
  });
  if (tokens.state !== state || typeof tokens.access_token !== 'string' || !tokens.access_token)
    throw new WebError(401, 'invalid_login');
  // users.get без user_ids возвращает текущий профиль именно в пространстве ID ВКонтакте.
  const user = await postForm(fetcher, 'https://api.vk.ru/method/users.get', {
    access_token: tokens.access_token,
    v: '5.199',
  });
  const profiles = user.response;
  if (
    !Array.isArray(profiles) ||
    profiles.length !== 1 ||
    !profiles[0] ||
    profiles[0].deactivated ||
    !Number.isSafeInteger(profiles[0].id) ||
    profiles[0].id <= 0
  )
    throw new WebError(503, 'profile_unverified');
  const userId: UserId = `vk:${profiles[0].id}`;
  const owner = isInstallationOwner(userId, config.ownerId);
  const session =
    owner || (await allowLocal?.(userId)) ? issueSession(userId, 'browser', clock()) : undefined;
  if (!store.finishBrowser(stateHash, browserHash, session?.record))
    throw new WebError(401, 'invalid_login');
  if (!session) throw new WebError(403, 'forbidden');
  return { token: session.token, role: owner ? ('owner' as const) : ('local' as const) };
}
