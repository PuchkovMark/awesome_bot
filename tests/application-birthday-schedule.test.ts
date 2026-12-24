import { expect, test, vi } from 'vitest';
import { fixture, answer, until } from './helpers/application-response-fixture';
import { birthdayDelivery } from '../src/storage/birthday-delivery';
import { birthdaySources } from '../src/storage/birthday-sources';
import { participantRegistryStore } from '../src/storage/participant-registry';

test('участник сохраняет дату и спрашивает о ближайших днях рождения без включения расписания', async () => {
  const complete = vi
    .fn()
    .mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({
        action: 'birthdaySet',
        evidence: 'мой день рождения',
        argument: '3 мая',
      }),
    })
    .mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({ action: 'nearestBirthdays', evidence: 'ближайшие др' }),
    })
    .mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify({ action: 'birthdayOptOut', evidence: 'не поздравляй меня' }),
    });
  const app = await fixture({
    greetings: { members: [41, 42, 73] },
    commandChoiceClient: { complete },
  });
  try {
    app.name(41, 'Николай');
    await app.journaled(app.submit('Всем привет', 41));
    await until(() =>
      expect(
        participantRegistryStore(app.storage).publicMembers(app.scope, Number.MAX_SAFE_INTEGER)
          .complete,
      ).toBe(true),
    );
    app.submit('[club314|Пенёк] запомни мой день рождения 3 мая', 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Запомнил 3 мая'));
    app.at(3000);
    app.submit('[club314|Пенёк] у кого ближайшие др', 42);
    await until(() => expect(app.sends.at(-1)?.text).toContain('Николай — 3 мая'));
    app.at(6000);
    app.submit('[club314|Пенёк] не поздравляй меня', 41);
    await until(() =>
      expect(birthdaySources(app.storage).roster(app.scope).get('vk:41')?.skip).toBe(true),
    );
    expect(birthdayDelivery(app.storage).read(app.scope).enabledAt).toBeNull();
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
