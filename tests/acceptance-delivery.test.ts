import { expect, test } from 'vitest';
import {
  checkedDelivery,
  ownerDelivery,
  pollEvidence,
  type Delivery,
} from './helpers/acceptance-delivery';

const observed: Delivery = {
  via: 'client',
  allowed: true,
  enabled: true,
  authorizedAtExecution: true,
  target: 'group:message-1',
  actualTarget: 'group:message-1',
  attempts: 1,
  receipt: 'confirmed',
  claimed: true,
  expected: ['photo', 'video', 'document'],
  visible: ['photo', 'video', 'document'],
};
test('196. Отдельные свидетельства доставки. Имитация и подтверждение отправителя не заменяют наблюдение клиента', () => {
  expect(checkedDelivery(observed)).toBe('confirmed');
  expect(checkedDelivery({ ...observed, via: 'mock' })).toBe('local');
  expect(checkedDelivery({ ...observed, visible: null })).toBe('missing');
  expect(checkedDelivery({ ...observed, claimed: false, receipt: 'unknown', visible: null })).toBe(
    'missing',
  );
  for (const update of [
    { receipt: 'unknown' as const },
    { receipt: 'rejected' as const },
    { actualTarget: 'other' },
    { authorizedAtExecution: false },
    { enabled: false },
    { allowed: false },
    { attempts: 2 },
    { visible: ['photo', 'video'] },
    { visible: ['video', 'photo', 'document'] },
  ])
    expect(checkedDelivery({ ...observed, ...update })).toBe('error');
  expect(checkedDelivery({ ...observed, attempts: 2, claimed: false, receipt: 'unknown' })).toBe(
    'error',
  );
});
test('196. Отказ до отправки не равен публикации. Проверяем отсутствие видимого действия', () => {
  const denied = {
    ...observed,
    allowed: false,
    attempts: 0,
    receipt: 'rejected' as const,
    claimed: false,
    expected: [],
    visible: [],
  };
  expect(checkedDelivery(denied)).toBe('confirmed');
  expect(checkedDelivery({ ...denied, visible: null })).toBe('missing');
  expect(checkedDelivery({ ...denied, visible: ['late'] })).toBe('error');
});
test('196. Один опрос и десять участников, переход последнего голоса меняет проценты', () => {
  const rounds = [
    { post: 1, votes: [0, 0, 0], percent: [0, 0, 0] },
    { post: 1, votes: [5, 3, 2], percent: [50, 30, 20] },
    { post: 1, votes: [4, 4, 2], percent: [40, 40, 20] },
  ];
  expect(pollEvidence(rounds, 10)).toBe(true);
  expect(pollEvidence(rounds, 9)).toBe(false);
  expect(pollEvidence(rounds.slice(1), 10)).toBe(false);
  rounds[2]!.post = 2;
  expect(pollEvidence(rounds, 10)).toBe(false);
  rounds[2]!.post = 1;
  rounds[2]!.percent[1] = 30;
  expect(pollEvidence(rounds, 10)).toBe(false);
});
test('196. Выбор в телефоне действует только в исходной привязке, отмена требует подтверждения', () => {
  const received = {
    ...observed,
    target: 'owner',
    actualTarget: 'owner',
    expected: ['file'],
    visible: ['file'],
  };
  const data = {
    binding: 'a',
    activeBinding: 'a',
    age: 599,
    handedBeforeConsent: false,
    assignments: 1,
    claimsCancelled: false,
    stopped: false,
    files: [
      { key: 'one', delivery: received },
      { key: 'two', delivery: received },
    ],
  };
  expect(ownerDelivery(data)).toBe('confirmed');
  for (const update of [
    { age: 600 },
    { activeBinding: 'b' },
    { claimsCancelled: true },
    { handedBeforeConsent: true },
    { assignments: 2 },
    { files: [data.files[0]!, data.files[0]!] },
  ])
    expect(ownerDelivery({ ...data, ...update })).toBe('error');
  expect(ownerDelivery({ ...data, files: data.files.slice(0, 1) })).toBe('missing');
  const lost = {
    key: 'one',
    delivery: { ...received, receipt: 'unknown' as const, claimed: false, visible: null },
  };
  expect(ownerDelivery({ ...data, files: [lost, data.files[1]!] })).toBe('missing');
  expect(
    ownerDelivery({
      ...data,
      files: [{ ...lost, delivery: { ...lost.delivery, attempts: 2 } }, data.files[1]!],
    }),
  ).toBe('error');
});
