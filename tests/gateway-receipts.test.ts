import { test, expect } from 'vitest';
import { openGatewayStore } from '../src/gateway/storage';
import { gatewayReceipts } from '../src/gateway/receipts';
import { storageFixture } from './helpers/storage-fixture';
test('выдача, подтверждение и сомнение фиксируются отдельно для каждого чата', () => {
  const f = storageFixture();
  let store = openGatewayStore(f.path, 314);
  try {
    const first = gatewayReceipts(store.db, () => 1);
    expect(first.begin('vk:74/3', 'issued')).toBe(true);
    expect(first.begin('vk:75/3', 'issued')).toBe(true);
    expect(first.change('vk:74/3', 'issued', 'accepted')).toBe(true);
    expect(first.change('vk:75/3', 'issued', 'uncertain')).toBe(true);
    expect(first.begin('vk:76/1', 'notice')).toBe(true);
    const send = first.find('vk:76/1')!.send_id;
    expect(send).toBeGreaterThan(0);
    store.close();
    store = openGatewayStore(f.path, 314);
    const after = gatewayReceipts(store.db, () => 31 * 86400000);
    expect(after.begin('vk:74/3', 'issued')).toBe(false);
    expect(after.change('vk:75/3', 'issued', 'accepted')).toBe(false);
    expect(after.begin('vk:76/1', 'notice')).toBe(false);
    expect(after.find('vk:76/1')?.send_id).toBe(send);
    after.cleanup();
    expect(after.find('vk:74/3')).toBeUndefined();
    expect(after.find('vk:75/3')?.state).toBe('uncertain');
  } finally {
    store.close();
    f.cleanup();
  }
});
