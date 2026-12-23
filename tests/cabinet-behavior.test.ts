import { test, expect } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
test.each(['owner', 'local'] as const)(
  '%s · поведение и пояснения ограничены выбранной группой',
  async (view) => {
    const { storage, controls } = await controlFixture();
    const { save, read } = controls(view);
    try {
      expect(await save({ kind: 'mode', mode: 'active' })).toBe('done');
      expect(await save({ kind: 'quietHours', hours: { start: 1380, end: 360 } })).toBe('done');
      expect(await save({ kind: 'timezone', value: 'Asia/Novosibirsk' })).toBe('done');
      expect(await save({ kind: 'timezone', value: 'fake' })).toBe('invalid');
      expect(await save({ kind: 'persona', value: (await read()).personas[1]!.id })).toBe('done');
      expect(await save({ kind: 'extend', minutes: 15 })).toBe('invalid');
      expect(await save({ kind: 'pause' })).toBe('done');
      const until = (await read()).pausedUntil!;
      expect(await save({ kind: 'extend', minutes: 5 })).toBe('done');
      expect(await read()).toMatchObject({
        pausedUntil: until + 300000,
        quietHours: { start: 1380, end: 360 },
        explanation: null,
        timezone: 'Asia/Novosibirsk',
      });
      expect(await save({ kind: 'disableAutonomous' })).toBe('invalid');
      expect(await save({ kind: 'disableAutonomous' }, true)).toBe('done');
    } finally {
      await storage.close();
    }
  },
);
