import { expect, test } from 'vitest';
import { introductionText } from '../src/core/chat-onboarding/introduction-text';
import {
  canonicalTimezone,
  parseTimezoneCommand,
  timezoneCommand,
} from '../src/core/chat-onboarding/timezone';
import { splitVkText } from '../src/channels/vk/outbound-text';

test('условия кратко упомянуты в одном приветствии', () => {
  const text = introductionText('Europe/Moscow');
  for (const part of [
    'Привет, я Пенёк!',
    'внешние сервисы',
    '/отключить-профиль',
    'Europe/Moscow',
    '/часовой-пояс',
    '/помощь',
  ])
    expect(text).toContain(part);
  expect(text.length).toBeLessThan(280);
  expect(splitVkText(text)).toEqual([text]);
});
test('синоним пояса сводится к именованной зоне', () => {
  expect(parseTimezoneCommand(`${timezoneCommand} US/Eastern`)).toBe('US/Eastern');
  expect(parseTimezoneCommand(`Расскажи о команде ${timezoneCommand}`)).toBeNull();
  expect(canonicalTimezone('US/Eastern')).toBe('America/New_York');
  expect(canonicalTimezone('GMT')).toBe('UTC');
  expect(canonicalTimezone('+03:00')).toBeNull();
  expect(canonicalTimezone('Mars/Olympus')).toBeNull();
});
