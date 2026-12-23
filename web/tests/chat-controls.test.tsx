// @vitest-environment jsdom
import { test, expect, vi } from 'vitest';
import { localRoute, localHash } from '../src/shared/local-route';
import { createCabinetClient } from '../src/shared/api';
test('закладка управления и защита от неполного ответа', async () => {
  const target = { chatId: 'vk:2000000001', generation: 1 } as const;
  const route = { ...target, section: 'controls' } as const;
  expect(localRoute(localHash(route))).toEqual(route);
  const client = createCabinetClient(new URL('http://localhost/'), vi.fn(), vi.fn(), async () =>
    Response.json({ mode: 'normal' }),
  );
  await expect(client.detail({ ...target, operation: 'local_controls' })).rejects.toMatchObject({
    reason: 'unavailable',
  });
});
