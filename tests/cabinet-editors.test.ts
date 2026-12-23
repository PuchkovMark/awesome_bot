import { expect, test } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
test('настройки новичков, граничные размеры, отдельные редакции паспорта', async () => {
  const { storage, read, save, scope } = await controlFixture();
  try {
    expect((await read()).questions).toHaveLength(16);
    expect(await save({ kind: 'welcome', value: 'Здравствуй, {имя}!' })).toBe('done');
    for (const enabled of [true, false]) {
      expect(await save({ kind: 'greeting', enabled })).toBe('done');
      for (const invitation of [true, false]) {
        expect(await save({ kind: 'invitation', enabled: invitation })).toBe('done');
        expect(await read()).toMatchObject({
          greeting: enabled,
          invitation,
          welcomeText: 'Здравствуй, {имя}!',
        });
      }
    }
    expect((await storage.versions.selected(scope, 'greeting_template'))?.text).toBe(
      'Здравствуй, {имя}!',
    );
    const lines = ['я'.repeat(2000)];
    expect(await save({ kind: 'questions', lines })).toBe('invalid');
    expect(await save({ kind: 'questions', lines }, true)).toBe('done');
    expect(await save({ kind: 'questions', lines: [lines[0] + '1'] })).toBe('invalid');
    expect((await read()).questions).toEqual(lines);
    const original = await read();
    for (const item of original.passport) {
      const cmd = {
        kind: 'passport',
        section: item.section,
        revision: item.revision,
        value: 'Я'.repeat(1500),
      } as const;
      expect(await save(cmd, false, original.token)).toBe('done');
      expect(await save(cmd)).toBe('conflict');
      expect(await save({ ...cmd, revision: 1, value: null })).toBe('invalid');
      expect(await save({ ...cmd, revision: 1, value: null }, true)).toBe('done');
    }
  } finally {
    await storage.close();
  }
});
