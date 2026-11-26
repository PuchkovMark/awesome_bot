import { createRoot } from 'react-dom/client';
import bridge from '@vkontakte/vk-bridge';
import { AdaptivityProvider, AppRoot, ConfigProvider } from '@vkontakte/vkui';
import '@vkontakte/vkui/dist/vkui.css';
import './style.css';
import { Cabinet } from './Cabinet';
import { createCabinetClient } from './api';

const client = createCabinetClient(
  new URL(location.href),
  (path) => history.replaceState(null, '', path),
  (url) => location.assign(url),
  fetch,
  window.self !== window.top,
);
if (client.mini) void bridge.send('VKWebAppInit').catch(() => {});

createRoot(document.getElementById('root')!).render(
  <ConfigProvider>
    <AdaptivityProvider>
      <AppRoot>
        <Cabinet client={client} />
      </AppRoot>
    </AdaptivityProvider>
  </ConfigProvider>,
);
