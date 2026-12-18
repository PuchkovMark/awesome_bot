import { resolve } from 'node:path';
import {
  ConfigError,
  readConfigParameters,
  vkOwner,
  type ConfigOptions,
} from '../../src/config/index';

export function loadWebConfig(options?: ConfigOptions) {
  const { cwd, values } = readConfigParameters(options);
  const origin = values.WEB_ORIGIN || 'http://localhost';
  const url = URL.parse(origin);
  if (
    !url ||
    url.origin !== origin ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  ) {
    throw new ConfigError('invalid', ['WEB_ORIGIN']);
  }
  for (const key of ['VK_ID_CLIENT_ID', 'VK_MINI_APP_ID'] as const) {
    if (values[key] && !/^[1-9]\d*$/.test(values[key])) throw new ConfigError('invalid', [key]);
  }
  function miniHostingOrigin(key: 'WEB_MINI_ORIGIN' | 'WEB_MINI_DEV_ORIGIN') {
    const origin = values[key];
    if (!origin) return;
    const url = URL.parse(origin);
    if (!url || url.protocol !== 'https:' || url.origin !== origin || !values.VK_MINI_APP_ID)
      throw new ConfigError('invalid', [key]);
    return origin;
  }
  const miniOrigin = miniHostingOrigin('WEB_MINI_ORIGIN');
  const miniDevOrigin = miniHostingOrigin('WEB_MINI_DEV_ORIGIN');
  const authPath = resolve(cwd, values.WEB_AUTH_DATABASE_PATH || '.awesome-bot-web/auth.sqlite');
  if (
    authPath.startsWith(resolve(cwd, 'backend', 'dist') + '/') ||
    authPath.startsWith(resolve(cwd, 'web') + '/') ||
    authPath.startsWith(resolve(cwd, 'node_modules') + '/') ||
    authPath.startsWith(resolve(cwd, 'dist') + '/') ||
    authPath.split('/').some((part) => ['backups', '.awesome-bot-maintenance'].includes(part)) ||
    (values.DATABASE_PATH && authPath === resolve(cwd, values.DATABASE_PATH))
  ) {
    throw new ConfigError('invalid', ['WEB_AUTH_DATABASE_PATH']);
  }
  return {
    origin,
    miniOrigin,
    ...(miniDevOrigin && { miniDevOrigin }),
    vkRedirectUri: url.hostname === 'localhost' && !url.port ? origin : origin + '/auth/return',
    authPath,
    ownerId: vkOwner(values),
    vkClientId: values.VK_ID_CLIENT_ID || undefined,
    miniAppId: values.VK_MINI_APP_ID || undefined,
    miniSecret: values.VK_MINI_APP_SECRET || undefined,
  };
}
export type WebConfig = ReturnType<typeof loadWebConfig>;
