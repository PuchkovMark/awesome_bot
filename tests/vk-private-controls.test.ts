import { expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import { controlsStand } from './helpers/private-controls-stand';

const visible = (text: string) => ({
  status: 'ok',
  terminalReply: { disposition: 'visible', text },
});
test.each([false, true])(
  'выбор формата при кнопках %s связан с одним вопросом и продолжает его один раз',
  async (buttons) => {
    const run = vi.fn(async (_input: { message: string }) => ({ runId: 'run' }));
    const s = await controlsStand({ run, waitForRun: async () => visible('Итог') }, buttons);
    try {
      s.send('Подготовь презентацию');
      await s.wait(() => s.find('В каком формате'));
      const question = s.find('В каком формате')!;
      expect(!!question.keyboard).toBe(buttons);
      s.send('Оба');
      await s.wait(() => s.find('конкретный вопрос'));
      s.send('Оба', question, true);
      await s.wait(() => s.find('без пересылок'));
      expect(run).not.toHaveBeenCalled();
      if (buttons) {
        s.click(question, 3, 'click-1');
        s.click(question, 3, 'click-1');
        await vi.waitFor(async () => expect((await s.pulse()).events).toHaveLength(1));
        // Обрыв после формирования первого ответа /pulse, до получения его исполнителем.
        expect((await s.pulse()).events).toHaveLength(1);
      } else s.send('Оба', question);
      await s.wait(() => s.find('Итог'));
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]![0].message).toContain('PPTX и PDF');
      s.send('PDF', question);
      await s.wait(() => s.find('выбор уже закрыт'));
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      await s.close();
    }
  },
  15000,
);
test('статус и отмена доступны во время выполнения. В шлюзе нет текста и пути', async () => {
  const wait = Promise.withResolvers<ReturnType<typeof visible>>();
  const run = vi.fn(async () => ({ runId: 'synthetic' }));
  const s = await controlsStand({ run, waitForRun: () => wait.promise });
  try {
    s.send('Сделай расчёт /workspace/secret-dir тайный текст');
    await s.wait(() => run.mock.calls.length === 1);
    s.send('Что сейчас в работе?');
    await s.wait(() => s.find('выполняется'));
    await s.wait(() => s.find('Задание принято'), 8000);
    const status = s.find('Задание принято')!;
    s.send('Отмени', status);
    await s.wait(() => s.find('не подтвердила остановку'));
    expect(run).toHaveBeenCalledTimes(1);
    wait.resolve(visible('Расчёт закончен'));
    await s.wait(() => s.find('Расчёт закончен'));
    expect(s.edits.length).toBeGreaterThan(0);
    expect(
      s.edits.every((edit) => edit.conversation_message_id === status.conversation_message_id),
    ).toBe(true);
    expect(JSON.stringify(s.sent)).not.toContain('secret-dir');
    const db = new Database(s.files.path, { readonly: true });
    try {
      expect(JSON.stringify(db.prepare('SELECT * FROM gateway_actions').all())).not.toMatch(
        /тайный текст|secret-dir|Расчёт закончен/u,
      );
    } finally {
      db.close();
    }
  } finally {
    wait.resolve(visible('done'));
    await s.close();
  }
}, 18000);
test('после отвязки поздний выбор и готовый результат закрыты', async () => {
  const wait = Promise.withResolvers<ReturnType<typeof visible>>();
  const run = vi.fn(async () => ({ runId: 'one' }));
  const s = await controlsStand({ run, waitForRun: () => wait.promise });
  try {
    s.send('Сделай презентацию');
    await s.wait(() => s.find('В каком формате'));
    const question = s.find('В каком формате')!;
    s.send('Другой запрос');
    await s.wait(() => run.mock.calls.length === 1);
    await s.operator('operator_unlink');
    s.click(question, 2, 'late');
    wait.resolve(visible('позднее'));
    expect((await s.tick()).binding).toBeNull();
    expect((await s.tick()).events).toEqual([]);
    expect(s.find('позднее')).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    await s.close();
  }
});

test('после чужой правки вопроса ответ на него не продолжает поручение', async () => {
  const run = vi.fn(async () => ({ runId: 'substituted' }));
  const s = await controlsStand({ run, waitForRun: async () => visible('Неверный ответ') });
  try {
    s.send('Сделай презентацию');
    await s.wait(() => s.find('В каком формате'));
    const q = s.find('В каком формате')!;
    const initial = q.text;
    q.text = 'Выберите другое действие';
    s.send('Оба', q);
    await s.wait(() => s.find('Ответьте на исходное сообщение'));
    expect(run).not.toHaveBeenCalled();
    q.text = initial;
    s.send('Оба', q);
    await s.wait(() => run.mock.calls.length === 1);
  } finally {
    await s.close();
  }
});
