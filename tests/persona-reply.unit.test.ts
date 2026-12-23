import { expect, test } from 'vitest';
import { prepareWording, renderWording } from '../src/core/personas/reply';
import type { PersonaSnapshot } from '../src/contracts/versioning';

const persona: PersonaSnapshot = {
  starterId: null,
  ref: { area: 'global', kind: 'persona', key: 'sample', version: 1 },
  text: 'Отвечай с лёгкой иронией.',
};

test('до согласия модель получает назначение уведомления, без пользовательского текста', () => {
  const hidden = 'Секрет человека, /правила, 20:00';
  const data = prepareWording({ kind: 'intro', text: hidden }, persona);
  expect(JSON.stringify(data.request)).not.toContain('Секрет');
  expect(JSON.stringify(data.request)).not.toContain(persona.text);
  expect(renderWording(data, 'Рад знакомству! {{data}}')).toBe('Рад знакомству! ' + hidden);
  for (const invalid of [
    'Привет',
    '{{data}} {{data}}',
    'Новый /стоп {{data}}',
    'В 18:00 {{data}}',
    'https://example.org {{data}}',
    '<｜DSML｜ {{data}}',
    'Готово, отправил! {{data}}',
    'Оставь все подробности в подстановке. {{data}}',
  ]) {
    expect(renderWording(data, invalid)).toBeUndefined();
  }
});

test('защищённые позиции однократны, содержимое подставляется без повторной обработки', () => {
  const data = prepareWording({ kind: 'plan', text: '✅ Первая $& {{data}}\n⬜ Вторая' }, persona);
  expect(JSON.stringify(data.request)).toContain('иронией');
  expect(JSON.stringify(data.request)).not.toContain('Первая');
  expect(renderWording(data, 'Мой план\n{{data}}')).toBe(
    'Мой план\n✅ Первая $& {{data}}\n⬜ Вторая',
  );
  expect(renderWording(data, '{{data}}')).toBeUndefined();
});

test('отказ на рисунок не подменяется подтверждением действия, техническая разметка не выходит наружу', () => {
  const refusal = prepareWording({ kind: 'drawingDenied', text: 'не печатать' }, persona);
  expect(JSON.stringify(refusal.request)).not.toContain('не печатать');
  expect(renderWording(refusal, 'Готово, картинка отправлена!')).toBeUndefined();
  expect(renderWording(refusal, 'Я правильно понял, что рисовать пока не нужно?')).toBe(
    'Заказ на рисунок не запущен. Я правильно понял, что рисовать пока не нужно?',
  );
  expect(renderWording(refusal, '<|DSML| calls>')).toBeUndefined();
});

test('выбор через «или» разрешён, сообщение о завершённой работе внутри вопроса отклоняется', () => {
  const data = prepareWording({ kind: 'drawingMeme', text: '' }, persona);
  const question = 'Сделать другой мем или изменить саму картинку?';
  expect(renderWording(data, question)).toBe(question);
  expect(renderWording(data, 'Вам создали рисунок или нужна другая картинка?')).toBeUndefined();
});

test.each(['drawingDenied', 'drawingUnknown'] as const)(
  '%s — проверяется вопрос целиком вместе с его предпосылкой',
  (kind) => {
    const data = prepareWording({ kind, text: 'не печатать' }, persona);
    for (const falseClaim of [
      'Я уже создал рисунок, показать?',
      'Как тебе получившийся рисунок?',
      'Всё получилось, что поправим?',
      'Согласие получено, рисую!',
      'Уточним, нужен ли сейчас рисунок, который я сделал?',
      'Как вам моя картина?',
      'Я уже закончил, покажу?',
      'Творение готово, взглянешь?',
      'Как оцените выполненную работу?',
    ])
      expect(renderWording(data, falseClaim)).toBeUndefined();
    expect(renderWording(data, 'Уточним, нужен ли сейчас рисунок?')).toContain(
      'Уточним, нужен ли сейчас рисунок?',
    );
    expect(renderWording(data, 'Так о чём поболтаем, пока кисти отдыхают?')).toContain(
      'кисти отдыхают?',
    );
  },
);

test('подготовленный файл не подтверждает доставку, ошибка генератора не меняет исход', () => {
  const caption = prepareWording({ kind: 'imageCaption', text: 'готово' }, persona);
  expect(renderWording(caption, 'VK принял картинку!')).toBeUndefined();
  expect(renderWording(caption, 'Лови мой рисунок!')).toBe('Лови мой рисунок!');
  const uncertain = prepareWording(
    { kind: 'drawingIssue', text: 'Результат неизвестен.' },
    persona,
  );
  expect(uncertain.request.system).toContain('Сразу переходи к сути');
  expect(renderWording(uncertain, 'Я даже не начинал.\n{{data}}')).toBeUndefined();
  expect(
    renderWording(
      uncertain,
      'Я сообщаю исключительно надёжные сведения после тщательной проверки.\n{{data}}',
    ),
  ).toBeUndefined();
  expect(renderWording(uncertain, 'Увы.\n{{data}}')).toBe('Увы.\nРезультат неизвестен.');
});

test('подпись документа не отрицает передачу и не объявляет её до квитанции', () => {
  const data = prepareWording({ kind: 'caption', text: 'В файле — памятка.' }, persona);
  expect(renderWording(data, 'Кратко о встрече.\n{{data}}')).toContain('В файле — памятка.');
  for (const line of ['Ничего не доставлял.', 'Отправила, смотри.', 'Файл не дошёл.']) {
    expect(renderWording(data, line + '\n{{data}}')).toBeUndefined();
  }
});

test.each(['imageCaption', 'editCaption'] as const)(
  'подпись %s допускает приглашение взглянуть и исключает ложные статусы',
  (kind) => {
    const data = prepareWording({ kind, text: 'картинка есть' }, persona);
    for (const invalid of [
      '',
      'Не удалось создать рисунок.',
      'Сбой сервиса.',
      'Получишь завтра!',
      'Невозможно показать результат.',
      'Взгляни! {{data}}',
      'Лови! Отправил.',
      'Провайдер недоступен.',
      'Смотри, ошибка!',
      'Оцени: status=ready',
      'Отказался рисовать.',
      'Всё в порядке.',
    ])
      expect(renderWording(data, invalid)).toBeUndefined();
    expect(renderWording(data, 'Взгляни на результат!')).toBe('Взгляни на результат!');
  },
);
