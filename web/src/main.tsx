import { createRoot } from 'react-dom/client';
import { AdaptivityProvider, AppRoot, ConfigProvider } from '@vkontakte/vkui';
import '@vkontakte/vkui/dist/vkui.css';
import './style.css';
import { Cabinet } from './Cabinet';

createRoot(document.getElementById('root')!).render(
  <ConfigProvider>
    <AdaptivityProvider>
      <AppRoot>
        <Cabinet />
      </AppRoot>
    </AdaptivityProvider>
  </ConfigProvider>,
);
