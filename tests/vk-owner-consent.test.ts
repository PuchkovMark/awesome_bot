import { expect, test, vi } from 'vitest';
import { ownerFixture } from './helpers/owner-vk-fixture';
import { assistantName } from '../src/channels/vk/owner-recipient';

test('3 адресата × 8 сочетаний доступности. Ровно один ответ, предложение не запускает помощника', async () => {
  const f = await ownerFixture();
  try {
    const names = ['harness', 'bot', 'codex'] as const;
    for (const target of names)
      for (let mask = 0; mask < 8; mask++) {
        for (const [i, name] of names.entries()) f.ready[name] = !!(mask & (1 << i));
        const first = names.find((n) => f.ready[n]);
        const before = f.sent.length,
          issued = f.submit.mock.calls.length;
        const { m, result } = await f.send(assistantName[target] + ', закрытый запрос');
        const selected = f.store.owner.get(m.cmid)!;
        expect(selected.target).toBe(target);
        const replies = f.sent.slice(before);
        if (f.ready[target]) {
          expect(selected.step).toBe(target === 'codex' ? 'done' : target);
          expect(result?.text).toBe(target === 'bot' ? 'закрытый запрос' : undefined);
          expect(f.store.next()?.cmid).toBe(target === 'harness' ? m.cmid : undefined);
          if (target === 'harness') f.store.finish(m.cmid, f.epoch);
          expect(f.submit).toHaveBeenCalledTimes(issued + Number(target === 'codex'));
          expect(replies).toHaveLength(Number(target === 'codex'));
        } else {
          expect(result).toBeUndefined();
          expect(f.store.next()).toBeUndefined();
          expect(f.submit).toHaveBeenCalledTimes(issued);
          expect(replies).toHaveLength(1);
          expect(replies[0]!.text).not.toContain('закрытый запрос');
          if (first) {
            expect(selected.step).toBe('offer');
            expect(selected.candidate).toBe(first);
            expect(replies[0]!.text).toContain(
              '[' +
                assistantName[first] +
                '] ' +
                assistantName[target] +
                ' сейчас недоступен. Взять задачу?',
            );
          } else expect(replies[0]!.text).toMatch(/^Сейчас все помощники недоступны/u);
        }
      }
  } finally {
    await f.close();
  }
});

test('два предложения, отдельное «Да», отказ и повтор ответа не открывают другой запрос', async () => {
  const f = await ownerFixture();
  try {
    f.ready.harness = false;
    const a = await f.send('первое', undefined, 33),
      b = await f.send('второе', undefined, 34);
    const [offerA, offerB] = f.sent;
    expect(f.download).not.toHaveBeenCalled();
    expect((await f.send('Да')).result).toBeUndefined();
    expect((await f.send('Нет', offerA)).result).toBeUndefined();
    expect((await f.send('Да', offerA)).result).toBeUndefined();
    expect(f.store.owner.get(a.m.cmid)?.step).toBe('cancelled');
    const answers = await Promise.all([f.send('Да', offerB), f.send('Да', offerB)]);
    expect(answers.filter((item) => item.result)).toHaveLength(1);
    expect(answers.find((item) => item.result)?.result).toMatchObject({
      text: 'второе',
      cmid: b.m.cmid,
      attachments: [{ reference: '73:34' }],
    });
    expect((await f.send('Да', offerB)).result).toBeUndefined();
    expect(f.submit).not.toHaveBeenCalled();
    f.ready.harness = true;
    const next = await f.send('снова по умолчанию');
    expect(f.store.next()?.cmid).toBe(next.m.cmid);
  } finally {
    await f.close();
  }
});

test('исправленный, удалённый или просроченный исходник не передаётся', async () => {
  const f = await ownerFixture();
  try {
    f.ready.harness = false;
    for (const broken of ['edit', 'removed', 'expired', 'file']) {
      const { m } = await f.send('исходное', undefined, 53);
      const original = f.rows.get(m.cmid)!;
      if (broken === 'edit') original.text = 'замена текста';
      if (broken === 'file') original.attachments = [];
      if (broken === 'removed') f.rows.delete(m.cmid);
      if (broken === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
      expect((await f.send('Да', f.sent.at(-1))).result).toBeUndefined();
      expect(f.store.owner.get(m.cmid)?.step).toBe(broken === 'expired' ? 'cancelled' : 'done');
      vi.restoreAllMocks();
    }
    expect(f.download).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});

test('при исчезновении замены требуется новое согласие на передачу в Codex', async () => {
  const f = await ownerFixture();
  try {
    f.ready.harness = false;
    const { m } = await f.send('личный текст', undefined, 55);
    f.ready.bot = false;
    await f.send('Да', f.sent.at(-1));
    expect(f.sent.at(-1)?.text).toContain('[Codex] Пенёк сейчас недоступен');
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.download).not.toHaveBeenCalled();
    const proposal = f.sent.at(-1);
    await f.send('Да', proposal);
    await f.send('Да', proposal);
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.submit.mock.calls[0]?.[0]).toMatchObject({
      text: m.text,
      cmid: m.cmid,
      files: [{ name: 'Личный файл.txt', data: Buffer.from('байты 55').toString('base64') }],
    });
    expect(f.download).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});
