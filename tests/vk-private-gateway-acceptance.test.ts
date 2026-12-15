import { expect, test, vi } from 'vitest';
import { fixture, peer, mention } from './helpers/application-response-fixture';
import { pollMessage, vkPollPages } from './helpers/vk-poll-pages';
import type { ServiceHandler } from '../src/contracts/bot-service';
const socket = process.env.VK_PRIVATE_GATEWAY_ACCEPTANCE_SOCKET;
test.skipIf(!socket)(
  'установленный Gateway принимает личку тестового адаптера, работает с файлом и возвращает ответ после перезапуска получателя',
  async () => {
    const feed = vkPollPages();
    let rpc: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
    const app = await fixture({
      privateBridgeSocket: socket!,
      startAt: 'real',
      transport: feed.transport,
      bindService(fn) {
        rpc = fn;
        return () => {};
      },
    });
    const wait = (check: () => Promise<void> | void, timeout = 100000) =>
      vi.waitFor(check, { timeout, interval: 250 });
    try {
      const status = () => rpc({ operation: 'operator_link_status' });
      await wait(
        async () => expect(await status()).toMatchObject({ value: { ready: true, linked: false } }),
        90000,
      );
      const code = await rpc({ operation: 'operator_link' });
      if (!code.ok) throw Error('pair');
      feed.add(pollMessage(73, 801, (code.value as { code: string }).code, 73));
      await wait(() =>
        expect(
          app.sends.some(
            (m) => m.peer_id === 73 && m.text === '[OpenClaw] Личка подключена к OpenClaw.',
          ),
        ).toBe(true),
      );
      feed.add(
        pollMessage(
          73,
          810,
          'Открой /workspace/check-115.txt с помощью инструмента read. Ответь только контрольным словом из файла.',
          73,
        ),
      );
      feed.add(pollMessage(peer, 811, mention, 73));
      await wait(
        () =>
          expect(
            app.sends.some((m) => m.peer_id === peer && m.text === 'Синтетический ответ'),
          ).toBe(true),
        10000,
      );
      await app.restart(true);
      await wait(
        () =>
          expect(
            app.sends.filter((m) => m.peer_id === 73 && m.text.toLowerCase().includes('брусника')),
          ).toHaveLength(1),
        160000,
      );
      feed.add(pollMessage(73, 810, 'Повтор страницы', 73));
      await wait(async () =>
        expect(await status()).toMatchObject({ value: { ready: true, linked: true } }),
      );
      expect(
        app.db
          .prepare(
            "SELECT count(*) FROM messages WHERE chat_id='vk:73' AND platform_message_id IN ('801','810')",
          )
          .pluck()
          .get(),
      ).toBe(0);
      await rpc({ operation: 'operator_unlink' });
      feed.add(pollMessage(73, 830, '/Показать расход', 73));
      await wait(() =>
        expect(
          app.sends.some((m) => m.peer_id === 73 && /расход|токен/u.test(m.text.toLowerCase())),
        ).toBe(true),
      );
      console.log(
        'Один Gateway, файл прочитан, перезапуск и повтор пережиты, беседа и команда после отвязки подтверждены.',
      );
    } finally {
      await app.close();
    }
  },
  320000,
);

const delays = process.env.VK_PRIVATE_GATEWAY_DELAY_TEST === '1';
test.skipIf(!socket || !delays).each(['run', 'waitForRun', 'getSessionMessages'])(
  'изолированный Gateway удерживает %s, следующая страница проходит',
  async (phase) => {
    const feed = vkPollPages();
    let rpc: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
    const app = await fixture({
      startAt: 'real',
      privateBridgeSocket: socket!,
      transport: feed.transport,
      bindService(fn) {
        rpc = fn;
        return () => {};
      },
    });
    const wait = (check: () => Promise<void> | void, timeout = 30000) =>
      vi.waitFor(check, { timeout, interval: 250 });
    try {
      const status = () => rpc({ operation: 'operator_link_status' });
      await wait(
        async () => expect(await status()).toMatchObject({ value: { ready: true, linked: false } }),
        90000,
      );
      const code = await rpc({ operation: 'operator_link' });
      if (!code.ok) throw Error('pair');
      feed.add(pollMessage(73, 901, (code.value as { code: string }).code, 73));
      await wait(() =>
        expect(app.sends.some((m) => m.text === '[OpenClaw] Личка подключена к OpenClaw.')).toBe(
          true,
        ),
      );
      feed.add(
        pollMessage(73, 910, 'delay_' + phase, 73),
        pollMessage(73, 911, 'второй личный запрос', 73),
      );
      const route = (id: number) =>
        app.db
          .prepare(
            'SELECT state,issued,timed_out-accepted_at AS elapsed FROM vk_private_routes WHERE cmid=?',
          )
          .get(id) as { state: string; issued: number; elapsed: number } | undefined;
      await wait(() => expect(route(910)?.issued).toBe(1));
      feed.add(pollMessage(peer, 912, mention, 73));
      await wait(() =>
        expect(app.sends.some((m) => m.peer_id === peer && m.text === 'Синтетический ответ')).toBe(
          true,
        ),
      );
      await wait(() => expect(route(911)?.state).toBe('done'), 620000);
      for (const id of [910, 911]) {
        const row = route(id)!;
        expect(row).toMatchObject({ state: 'done', issued: Number(id === 910) });
        expect(row.elapsed).toBeGreaterThanOrEqual(600000);
        expect(row.elapsed).toBeLessThan(605000);
        console.log('Задержка', phase, id, row.elapsed);
      }
      feed.add(pollMessage(73, 910, 'повтор', 73));
      await wait(async () =>
        expect(await status()).toMatchObject({ value: { ready: true, linked: true } }),
      );
      feed.add(pollMessage(73, 950, 'контроль восстановления', 73));
      await wait(() => expect(route(950)?.state).toBe('done'));
      const personal = app.sends.filter((s) => s.peer_id === 73).map((s) => s.text);
      expect(personal).toEqual([
        '[OpenClaw] Личка подключена к OpenClaw.',
        expect.stringContaining('подтвердить результат'),
        expect.stringContaining('Взять задачу?'),
        '[OpenClaw] синтетический результат',
      ]);
      expect(
        app.db
          .prepare(
            "SELECT count(*) FROM messages WHERE chat_id='vk:73' AND platform_message_id IN ('901','910','911','950')",
          )
          .pluck()
          .get(),
      ).toBe(0);
      await rpc({ operation: 'operator_unlink' });
    } finally {
      await app.close();
    }
  },
  790000,
);
