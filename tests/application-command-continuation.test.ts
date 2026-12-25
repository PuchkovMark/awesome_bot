import { test, expect } from 'vitest';
import { alice, twin, group, neighbor, profileFixture } from './helpers/profile-fact-fixture';
import { scopeFor } from './helpers/connection-scope';
import { commandRequestStore } from '../src/storage/command-request-store';

test('уточнение начинается с доставки, переживает открытие и расходуется один раз', async () => {
  const f = await profileFixture();
  try {
    let scope = await f.chat();
    const id = await f.message(scope, alice, '10', 30);
    const store = commandRequestStore(f.storage);
    const second = await f.chat(neighbor);
    expect(store.open(scope, id, alice, 'helpChoose')).toBe(true);
    expect(store.open(scope, id, alice, 'helpChoose')).toBe(false);
    expect(store.pending(scope, alice, '70', 50)).toBeUndefined();
    store.delivered(scope, id, '70', 100);
    expect(store.pending(second, alice, '70', 120)).toBeUndefined();
    await f.reopen();
    scope = scopeFor(f.storage, group);
    const reopened = commandRequestStore(f.storage);
    expect(reopened.pending(scope, twin, '70', 120)).toBeUndefined();
    expect(reopened.pending(scope, alice, '72', 120)).toBeUndefined();
    const request = reopened.pending(scope, alice, '70', 120)!;
    expect(request.action).toBe('helpChoose');
    expect(() =>
      reopened.complete(scope, request, alice, 160, () => {
        throw Error('rollback');
      }),
    ).toThrow();
    expect(reopened.complete(scope, request, alice, 180, () => 42)).toBe(42);
    expect(reopened.complete(scope, request, alice, 180, () => 43)).toBeUndefined();
    const later = await f.message(scope, alice, '12', 200);

    reopened.open(scope, later, alice, 'helpChoose');
    reopened.delivered(scope, later, '71', 300);
    expect(reopened.pending(scope, alice, '71', 900299)).toBeDefined();
    expect(reopened.pending(scope, alice, '71', 900300)).toBeUndefined();
  } finally {
    await f.close();
  }
});
