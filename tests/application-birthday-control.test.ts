import { expect, test, vi } from 'vitest';
import { fixture, answer, until } from './helpers/application-response-fixture';
import { birthdayDelivery } from '../src/storage/birthday-delivery';
import { localMinute } from '../src/core/chat-control/local-minute';
test('местное время распознаётся числом или вместе с частью суток', () => {
  expect(localMinute('в девять утра')).toBe(540);
  expect(localMinute('9 вечера')).toBe(1260);
  expect(localMinute('25:61')).toBeUndefined();
});
test('переключатель управляется словами и явными командами, сохраняет час и требует прав', async () => {
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({ action: 'greetOn', evidence: 'включи поздравления с др' }),
  }));
  const app = await fixture({ commandChoiceClient: { complete } });
  try {
    const state = () => birthdayDelivery(app.storage).read(app.scope);
    expect(state()).toMatchObject({ enabledAt: null, minute: 600 });
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
    );
    app.submit('/поздравления включить', 42);
    app.submit('/поздравления время 09:00', 41);
    await until(() => expect(state().minute).toBe(540));
    expect(state().enabledAt).toBeNull();
    app.submit('[club314|Пенёк] включи поздравления с др', 41);
    await until(() => expect(state().enabledAt).not.toBeNull());
    await until(() =>
      expect(app.sends.some((row) => row.text.includes('включено, 09:00'))).toBe(true),
    );
    app.submit('/настройки', 41);
    await until(() =>
      expect(
        app.sends.some((row) => row.text.includes('включено, 09:00') && row.text.includes('Режим')),
      ).toBe(true),
    );
    app.submit('/поздравления выключить', 41);
    await until(() => expect(state().enabledAt).toBeNull());
    expect(state().minute).toBe(540);
  } finally {
    await app.close();
  }
});
