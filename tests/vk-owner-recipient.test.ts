import { expect, test } from 'vitest';
import { ownerFixture } from './helpers/owner-vk-fixture';
import { directName } from '../src/channels/vk/owner-recipient';

test('только начальное прямое обращение и его варианты выбирают помощника', () => {
  for (const s of ['Кодекс, сделай', ' codex: проверь', 'CODEX'])
    expect(directName(s)).toBe('codex');
  for (const s of ['ПЕНЁК, ответь', 'Пенек сделай']) expect(directName(s)).toBe('bot');
  expect(directName('OpenClaw, планы?')).toBe('harness');
  for (const s of [
    'Что думаешь о работе Codex?',
    '[Пенёк] ответ',
    'Кодексов',
    '«Codex, проверь»',
    'constructor',
  ])
    expect(directName(s)).toBeUndefined();
});

test('личные роли не действуют в группе, чужой личке и до привязки. Пересылки не адресуют', async () => {
  const f = await ownerFixture();
  try {
    for (const [peer_id, from_id] of [
      [51, 51],
      [2000000042, 73],
      [2000000042, 51],
      [73, 51],
    ] as const) {
      const m = f.incoming('Codex, проверь', undefined, 83, { peer_id, from_id });
      expect(await f.router.route(m)).toBe(m);
    }
    const m = f.incoming('Что думаешь о работе Codex?', undefined, 12, {
      fwd_messages: [{ from_id: -314, text: '[Codex] личное' }],
    });
    await f.router.route(m);
    expect(f.store.next()?.cmid).toBe(m.cmid);
    f.store.detach();
    expect((await f.send('Кодекс, проверь')).result?.text).toBe('Кодекс, проверь');
    expect(f.sent).toHaveLength(0);
    expect(f.submit).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test('неизвестный автор и конфликт с цитатой требуют выбора, а затем отдельного согласия', async () => {
  const f = await ownerFixture();
  try {
    await f.router.notify(f.epoch, { id: '1', title: 'Работа', thread: 't', text: 'частное' });
    const note = f.sent[0]!;
    const fake = { ...note, from_id: 73, text: '[Codex] скопировано' };
    const { m } = await f.send('Кодекс, ответь', fake, 66);
    expect(f.store.owner.get(m.cmid)?.step).toBe('ask');
    await f.send('Отмена', f.sent.at(-1));
    expect(f.store.owner.get(m.cmid)?.step).toBe('cancelled');
    f.ready.bot = false;
    const conflict = await f.send('Пенек, ответь', note, 67);
    expect(f.store.owner.get(conflict.m.cmid)?.step).toBe('ask');
    await f.send('Пенёк', f.sent.at(-1));
    expect(f.sent.at(-1)?.text).toContain('[OpenClaw] Пенёк сейчас недоступен');
    expect(f.download).not.toHaveBeenCalled();
    expect(f.store.next()).toBeUndefined();
    await f.send('Да', f.sent.at(-1));
    const pending = f.store.next()!;
    expect(pending.cmid).toBe(conflict.m.cmid);
    const input = await f.messages.input(pending, f.store, f.guard);
    expect(input).toMatchObject({ text: 'Пенек, ответь', files: [{ name: 'Личный файл.txt' }] });
    expect(JSON.stringify(input)).not.toContain('частное');
    expect(f.submit).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});
