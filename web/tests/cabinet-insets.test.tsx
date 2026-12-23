// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  isEmbedded: () => false,
  isWebView: () => false,
  subscribe: vi.fn<(listener: (event: unknown) => void) => void>(),
  send: vi.fn(async (_method: string) => ({})),
}));
vi.mock('@vkontakte/vk-bridge', () => ({ default: bridge }));
vi.mock('../src/main', () => ({ renderCabinet: vi.fn() }));

const root = document.documentElement;
afterEach(() => {
  delete root.dataset.vkMobile;
  root.style.removeProperty('--vk-inset-top');
  history.replaceState(null, '', '/');
  vi.clearAllMocks();
  vi.resetModules();
});

test('первый отступ VK доступен до отрисовки, после поворота можно вернуть ноль', async () => {
  history.replaceState(null, '', '/?vk_platform=mobile_iphone');
  await import('../src/boot');
  expect(bridge.subscribe).toHaveBeenCalledBefore(bridge.send);
  expect(bridge.send).toHaveBeenCalledWith('VKWebAppInit');
  expect(root.dataset.vkMobile).toBe('ios');
  const notify = bridge.subscribe.mock.calls[0]?.[0];
  if (!notify) throw new Error('Нет подписки на размеры VK');
  const inset = () => root.style.getPropertyValue('--vk-inset-top');
  notify({ detail: { type: 'VKWebAppUpdateConfig', data: { insets: { top: 88 } } } });
  expect(inset()).toBe('88px');
  for (const top of [-1, NaN, Infinity, '64px', undefined]) {
    notify({ detail: { type: 'VKWebAppUpdateInsets', data: { insets: { top } } } });
  }
  notify({ detail: { type: 'VKWebAppUpdateConfig', data: { appearance: 'dark' } } });
  expect(inset()).toBe('88px');
  notify({ detail: { type: 'VKWebAppUpdateInsets', data: { insets: { top: 0 } } } });
  expect(inset()).toBe('0px');
});

test.each([
  ['mobile_iphone_messenger', 'ios'],
  ['mobile_ipad', 'ios'],
  ['mobile_android', 'android'],
  ['mobile_android_messenger', 'android'],
  ['mobile_web', undefined],
  ['desktop_web', undefined],
  ['', undefined],
])('учитывает верхнюю панель только в приложении VK (%s)', async (platform, mobile) => {
  history.replaceState(null, '', platform ? '/?vk_platform=' + platform : '/');
  await import('../src/boot');
  expect(root.dataset.vkMobile).toBe(mobile);
  expect(bridge.subscribe).toHaveBeenCalledTimes(mobile ? 1 : 0);
  expect(bridge.send).toHaveBeenCalledTimes(platform ? 1 : 0);
});
