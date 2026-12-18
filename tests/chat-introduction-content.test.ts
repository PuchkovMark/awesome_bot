import { expect, test } from 'vitest';
import {
  introductionText,
  noticeCovers,
  weatherDisclosure,
  speechDisclosure,
  messagePhotoDisclosure,
  choiceDisclosure,
  activeGroupReplyDisclosure,
} from '../src/core/chat-onboarding/introduction-text';
import {
  canonicalTimezone,
  parseTimezoneCommand,
  timezoneCommand,
} from '../src/core/chat-onboarding/timezone';
import { splitVkText } from '../src/channels/vk/outbound-text';

const version = {
  provider: 'OpenCode Go',
  dataPolicy: 'history',
  storagePolicy: 'one',
  detailsText: [weatherDisclosure, messagePhotoDisclosure, choiceDisclosure].join('\n'),
  detailsUrl: 'https://example.test/disclosure/2',
  ownerContact: 'Тестовый контакт',
  profileNotice: 'Прежний подробный текст про профиль',
  version: 2,
  requiredVersion: 2,
};

test.each([true, false])('краткое групповое уведомление с настройками, обновление %s', (update) => {
  const text = introductionText(version, 'Europe/Moscow', update);
  const title = update ? 'Обновились условия работы Пенька.' : 'Пенёк подключён к беседе.';
  expect(text).toBe(
    [
      `${title} Я могу запоминать отдельные факты о вас и обрабатывать сообщения и вложения через внешние сервисы.`,
      'Отключить профиль — /отключить-профиль.',
      'Часовой пояс — Europe/Moscow (/часовой-пояс). Список команд — /помощь',
    ].join('\n'),
  );
  expect(text.length).toBeLessThan(280);
  expect(splitVkText(text)).toEqual([text]);
  const without = introductionText({ ...version, profileNotice: null }, 'UTC', update);
  expect(without).not.toMatch(/факты|профиль/u);
  expect(without).toContain('Я могу обрабатывать сообщения и вложения через внешние сервисы.');
  expect(without).toContain('UTC');
});

test('краткий текст действует только целиком и в пределах возможностей своей версии', () => {
  const text = introductionText(version, 'UTC', false);
  const row = { kind: 'introduction', text } as const;
  for (const part of [
    weatherDisclosure,
    messagePhotoDisclosure,
    choiceDisclosure,
    activeGroupReplyDisclosure,
  ])
    expect(noticeCovers(version, row, part)).toBe(true);
  expect(noticeCovers(version, row, speechDisclosure)).toBe(false);
  expect(noticeCovers({ ...version, provider: 'Иной' }, row, messagePhotoDisclosure)).toBe(false);
  expect(noticeCovers(version, { ...row, kind: 'owner' }, weatherDisclosure)).toBe(false);
  expect(noticeCovers(version, { ...row, kind: 'update' }, weatherDisclosure)).toBe(false);
  for (const invalid of [
    null,
    text.slice(0, -1),
    text.replace('UTC', 'Mars/Olympus'),
    text.replace('через внешние сервисы', ''),
    text + ' ещё',
  ])
    expect(noticeCovers(version, { ...row, text: invalid }, weatherDisclosure)).toBe(false);
});

test('синоним пояса сводится к именованной зоне', () => {
  expect(parseTimezoneCommand(`${timezoneCommand} US/Eastern`)).toBe('US/Eastern');
  expect(parseTimezoneCommand(`Расскажи о команде ${timezoneCommand}`)).toBeNull();
  expect(canonicalTimezone('US/Eastern')).toBe('America/New_York');
  expect(canonicalTimezone('GMT')).toBe('UTC');
  expect(canonicalTimezone('+03:00')).toBeNull();
  expect(canonicalTimezone('Mars/Olympus')).toBeNull();
});
