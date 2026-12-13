import bridge from '@vkontakte/vk-bridge';
import { createCabinetClient } from './shared/api';
import { hostedMiniFetch } from './vk/hosted-mini';

const address = new URL(location.href);
const apiOrigin: string | undefined = import.meta.env.VITE_CABINET_API_ORIGIN;
const api = apiOrigin ? new URL(apiOrigin) : null;
const client = createCabinetClient(
  address,
  (path) => history.replaceState(null, '', path),
  (url) => location.assign(url),
  api && api.origin !== location.origin && api.hostname.endsWith('.a.tuna.free')
    ? hostedMiniFetch(api, address.search)
    : fetch,
  bridge.isEmbedded(),
  apiOrigin,
);
if (client.mini) void bridge.send('VKWebAppInit').catch(() => {});

void import('./main')
  .then(({ renderCabinet }) => renderCabinet(client))
  .catch(() => {
    const root = document.getElementById('root');
    if (root)
      root.textContent =
        'Не удалось загрузить интерфейс кабинета. Откройте мини-приложение ещё раз.';
  });
