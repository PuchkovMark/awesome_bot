import { expect, test, vi } from 'vitest';
import type { LlmRequest } from '../src/llm/types';
import { renderReceipt, unconfirmedSubmission } from '../src/core/questionnaire/receipt';
import {
  saveSubmittedQuestionnaire,
  submittedQuestionnaireHint,
} from '../src/core/questionnaire/text';
import { personalDataStore } from '../src/storage/personal-data-store';
import { answer, fixture, mention } from './helpers/application-response-fixture';

const group = {
  limit: 25,
  threshold: 25,
  modelContextTokens: 32768,
  greetings: { members: [41, 42] },
};
const count = (app: Awaited<ReturnType<typeof fixture>>) =>
  app.db
    .prepare("SELECT count(*) FROM profile_facts WHERE source_kind='self' AND change_kind='set'")
    .pluck()
    .get();

test('в реплике о записи только проверенный исход и фактическое число полей', () => {
  expect(renderReceipt({ outcome: 'saved', recorded: 3 }, 'Сохранил {{data}} поля анкеты.')).toBe(
    'Сохранил 3 поля анкеты.',
  );
  expect(
    renderReceipt(
      { outcome: 'partial', recorded: 2 },
      'Анкета сохранена частично — {{data}} поля.',
    ),
  ).toBe('Анкета сохранена частично — 2 поля.');
  for (const text of [
    'Я всё записал!',
    'Сохранил анкету {{data}}.',
    'Записал все {{data}} поля.',
    'Анкета сохранена частично, {{data}} из 7.',
    'Не сохранил {{data}} поля частично.',
  ])
    expect(renderReceipt({ outcome: 'partial', recorded: 2 }, text)).toBeUndefined();
  for (const outcome of ['denied', 'unknown', 'empty', 'duplicate'] as const)
    expect(
      renderReceipt({ outcome }, 'Не удалось проверить доступ. Но анкету сохранил.'),
    ).toBeUndefined();
  for (const text of [
    'Анкета сохранена!',
    'Внёс всё в профиль.',
    'Я же запомнил твою анкету.',
    'Профиль успешно обновлён.',
    'Вашу анкету зафиксировал.',
  ])
    expect(unconfirmedSubmission(text), text).toBe(true);
  for (const text of [
    'Как посмотреть анкету?',
    'Анкету не записал.',
    'Сохранить анкету можно отдельной командой.',
    'Файл сохранён.',
  ])
    expect(unconfirmedSubmission(text), text).toBe(false);
});

test('просьба без команды, отрицание и справка не подтверждают запись даже при прямом ответе модели', async () => {
  const app = await fixture(group);
  try {
    app.complete.mockResolvedValue({
      ...answer,
      text: 'Готово, добавил всё в профиль. Ваша анкета сохранена!',
    });
    for (const [index, text] of [
      'проверь черновик анкеты',
      'только прочитай, ничего не записывай',
      'как посмотреть свою анкету?',
    ].entries()) {
      app.at(2000 + index * 22000);
      const id = app.submit(mention + ' ' + text);
      await app.trace(id, 10000);
      expect(app.sends.at(-1)?.text).toBe(submittedQuestionnaireHint);
      expect(count(app)).toBe(0);
    }
  } finally {
    await app.close();
  }
}, 35000);

test('после потери квитанции и рестарта модель видит только исход, повтор меняет ноль полей', async () => {
  const complete = vi.fn(async (request: LlmRequest) => {
    const data = JSON.parse(request.messages[0]!.text!) as { submission?: { outcome: string } };
    if (!data.submission) return { ...answer, text: 'Привет!\n{{data}}' };
    return {
      ...answer,
      text:
        data.submission?.outcome === 'duplicate'
          ? 'Повторно ничего не записал.'
          : 'Сохранил {{data}} поля анкеты.',
    };
  });
  const app = await fixture({ ...group, personaClient: { complete } });
  try {
    app.at(1000);
    const source = app.submit('Имя: Василиса\nГород (только боту): Торжок', 42);
    await app.journaled(source);
    app.failSend((text) => (text.includes('поля анкеты') ? 'unknownAfterDelivery' : undefined));
    const id = app.submit(saveSubmittedQuestionnaire, 41, app.message(source));
    await app.trace(id, 15000);
    expect(count(app)).toBe(2);
    expect(app.sends.at(-1)?.text).toBe('Сохранил 2 поля анкеты.');
    const message = complete.mock.calls.at(-1)![0].messages[0]!.text!;
    expect(JSON.parse(message)).toMatchObject({ submission: { outcome: 'saved', recorded: 2 } });
    expect(message).not.toMatch(/Василиса|Торжок|vk:4[12]/u);
    app.failSend(undefined);
    await app.restart(true);
    app.at(25000);
    const again = app.submit(saveSubmittedQuestionnaire, 41, app.message(source));
    await app.trace(again, 15000);
    expect(count(app)).toBe(2);
    expect(app.sends.at(-1)?.text).toContain('Повторно ничего не записал');
  } finally {
    await app.close();
  }
}, 45000);

test.each(['отказ', 'сбой', 'отзыв'] as const)(
  'проверка доступа и сбоя оформления после записи — %s',
  async (mode) => {
    let revoke = () => {};
    const complete = vi.fn(async (request: LlmRequest) => {
      if (!JSON.parse(request.messages[0]!.text!).submission)
        return { ...answer, text: 'Привет!\n{{data}}' };
      if (mode === 'сбой') throw Error('test');
      if (mode === 'отзыв') revoke();
      return {
        ...answer,
        text: mode === 'отзыв' ? 'Сохранил {{data}} поле анкеты.' : 'Анкета сохранена!',
      };
    });
    const app = await fixture({ ...group, personaClient: { complete } });
    try {
      complete.mockClear();
      app.at(1000);
      const source = app.submit('Город: Бологое', 42);
      await app.journaled(source);
      revoke = () => {
        personalDataStore(app.storage).disable(app.scope, 'vk:42', app.start + 2000);
      };
      if (mode === 'отказ') revoke();
      const id = app.submit(saveSubmittedQuestionnaire, 41, app.message(source));
      await app.trace(id, 12000);
      const sent = app.sends.map((x) => x.text).join('\n');
      expect(sent).not.toContain('Бологое');
      if (mode === 'сбой') expect(sent).toContain('Анкета сохранена. Записано полей — 1.');
      else expect(sent).not.toMatch(/сохранена|сохранил 1 поле/iu);
      if (mode !== 'отзыв') expect(count(app)).toBe(mode === 'сбой' ? 1 : 0);
      expect(complete).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  },
  20000,
);
