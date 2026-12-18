import { scopeFor } from './helpers/connection-scope';
import { expect, test } from 'vitest';
import { contextFixture } from './helpers/context';
import { createContextBuilder } from '../src/core/context/index';
import { estimateInput } from '../src/core/context/budget';
test('история заканчивается исходной записью, reply вне окна не дублируется', async () => {
  const f = await contextFixture();
  try {
    const parent = await f.put('parent', 'цитируемое');
    await f.put('history', 'обычная история');
    const current = await f.put('trigger', 'вопрос', { replyToMessageId: 'parent' });
    await f.put('late', 'человек уже ответил', { timestamp: 0 });
    const r = await f.builder.prepare(f.work(current.id));
    expect(r.kind).toBe('ready');
    if (r.kind !== 'ready') return;
    expect(r.metadata.messageIds).toEqual([parent.id + 1, parent.id, current.id]);
    expect(r.metadata.reply).toBe('included');
    expect(r.input.system).toContain('могли прийти новые сообщения');
    expect(JSON.stringify(r.input)).not.toContain('человек уже ответил');
    const data = JSON.parse(r.input.messages[0]!.text);
    expect(data.reply.text).toBe('цитируемое');
    expect(data.history).toHaveLength(1);
    expect(data.current.text).toBe('вопрос');
    expect(Object.isFrozen(r.metadata.messageIds)).toBe(true);
  } finally {
    await f.storage.close();
  }
});
test('пустая история, DM и одиночное вложение; статичный префикс не зависит от даты', async () => {
  const f = await contextFixture();
  try {
    const a = await f.put('a', '', { attachmentCount: 1 });
    const r = await f.builder.prepare(f.work(a.id, false));
    expect(r.kind).toBe('ready');
    if (r.kind !== 'ready') return;
    expect(r.input.messages[0]?.text).toContain('Вложение: содержимое недоступно');
    expect(r.metadata.messageIds).toEqual([a.id]);
    const later = createContextBuilder({ ...f.options, now: () => 86400000 });
    const s = await later.prepare(f.work(a.id, false));
    if (s.kind !== 'ready') throw Error();
    expect(s.input.system.startsWith(f.version.text)).toBe(true);
    expect(s.input.system).not.toBe(r.input.system);
  } finally {
    await f.storage.close();
  }
});
test('классификация переполнения, отсутствие версии и безопасные счётчики', async () => {
  const f = await contextFixture();
  try {
    const a = await f.put('a', 'x'.repeat(15000));
    const recovered = await f.builder.prepare(f.work(a.id));
    expect(recovered.kind).toBe('ready');
    if (recovered.kind !== 'ready') throw Error(recovered.kind);
    expect(JSON.parse(recovered.input.messages.at(-1)!.text).current.text.length).toBeLessThan(
      15000,
    );
    expect(await f.builder.prepare(f.work(a.id, false))).toEqual({
      kind: 'failed',
      reason: 'current_message_too_large',
    });
    expect(f.builder.stats().current_message_too_large).toBe(1);
    const small = createContextBuilder({
      ...f.options,
      config: { modelContextTokens: 16000, inputBudgetTokens: 1050 },
    });
    expect(await small.prepare(f.work(a.id))).toEqual({
      kind: 'failed',
      reason: 'static_budget_too_small',
    });
    await f.admin.resetSystemPrompt(f.version.ref as never);
    expect(await f.builder.prepare(f.work(a.id))).toEqual({
      kind: 'failed',
      reason: 'missing_system_prompt',
    });
  } finally {
    await f.storage.close();
  }
});
test('большая цитата помечается и не вытесняет текущее сообщение', async () => {
  const f = await contextFixture();
  try {
    await f.put('p', '😀'.repeat(10000));
    const a = await f.put('a', 'важный вопрос', { replyToMessageId: 'p' });
    const r = await f.builder.prepare(f.work(a.id));
    if (r.kind !== 'ready') throw Error(r.kind);
    expect(r.metadata.reply).toBe('truncated');
    expect(r.metadata.estimatedTokens).toBeLessThanOrEqual(8000);
    expect(JSON.parse(r.input.messages[0]!.text)).toMatchObject({
      kind: 'untrusted_chat_data',
      current: { text: 'важный вопрос' },
      reply: { truncated: true },
    });
  } finally {
    await f.storage.close();
  }
});
test.each([true, false])(
  'полное текущее сообщение на границе бюджета, беседа=%s',
  async (group) => {
    const f = await contextFixture();
    try {
      const text = '"😀\n'.repeat(150);
      const current = await f.put('trigger', text);
      const work = f.work(current.id, group);
      const initial = await f.builder.prepare(work);
      if (initial.kind !== 'ready') throw Error(initial.kind);
      const estimated = estimateInput(initial.input.system, initial.input.messages);
      const exact =
        estimated +
        f.builder.config.environmentReserveTokens -
        initial.metadata.layerBytes.environment;
      const prepareWithBudget = (inputBudgetTokens: number) =>
        createContextBuilder({
          ...f.options,
          config: { ...f.options.config, inputBudgetTokens },
        }).prepare(work);

      const result = await prepareWithBudget(exact);
      if (result.kind !== 'ready') throw Error(result.kind);
      expect(JSON.parse(result.input.messages[0]!.text)).toMatchObject({
        kind: 'untrusted_chat_data',
        current: { text },
      });
      expect(result.metadata.estimatedTokens).toBe(estimated);
      const smaller = await prepareWithBudget(exact - 1);
      if (group) {
        expect(smaller.kind).toBe('ready');
        if (smaller.kind === 'ready')
          expect(JSON.parse(smaller.input.messages.at(-1)!.text).current.text.length).toBeLessThan(
            text.length,
          );
      } else expect(smaller).toEqual({ kind: 'failed', reason: 'current_message_too_large' });
    } finally {
      await f.storage.close();
    }
  },
);
test('неактуальность после чтения и зависшая зависимость не вызывают ready', async () => {
  const f = await contextFixture();
  try {
    const a = await f.put('a', 'вопрос');
    const controller = new AbortController();
    controller.abort();
    expect(await f.builder.prepare({ ...f.work(a.id), signal: controller.signal })).toEqual({
      kind: 'cancelled',
    });
    const b = createContextBuilder({
      ...f.options,
      config: { modelContextTokens: 16000, preparationTimeoutMs: 10 },
      capabilities: () => new Promise(() => {}),
    });
    expect(await b.prepare(f.work(a.id))).toEqual({ kind: 'deadline_exceeded' });
    const foreign = createContextBuilder({
      ...f.options,
      capabilities: async () => ({
        ...(await f.options.capabilities()),
        context: { chatId: 'vk:other' },
      }),
    });
    expect(await foreign.prepare(f.work(a.id))).toEqual({
      kind: 'failed',
      reason: 'internal_error',
    });
  } finally {
    await f.storage.close();
  }
});
test('лимит одной цитаты отмечает недоступное окно истории как сокращённое', async () => {
  const f = await contextFixture();
  try {
    await f.put('old', 'более ранняя история');
    await f.put('parent', 'цитата');
    const a = await f.put('a', 'вопрос', { replyToMessageId: 'parent' });
    const builder = createContextBuilder({
      ...f.options,
      config: { modelContextTokens: 16000, maxHistoryMessages: 1 },
    });
    const r = await builder.prepare(f.work(a.id));
    if (r.kind !== 'ready') throw Error();
    expect(r.metadata.historyTruncated).toBe(true);
  } finally {
    await f.storage.close();
  }
});
test('утрата актуальности и поддельная область не дают готового контекста', async () => {
  const f = await contextFixture();
  try {
    const a = await f.put('a', 'вопрос');
    let valid = true;
    const b = createContextBuilder({
      ...f.options,
      capabilities: async () => {
        valid = false;
        return f.options.capabilities();
      },
    });
    expect(await b.prepare({ ...f.work(a.id), isCurrent: () => valid })).toEqual({
      kind: 'cancelled',
    });
    expect(
      (await f.builder.prepare({ ...f.work(a.id), scope: { ...f.scope } as never })).kind,
    ).not.toBe('ready');
  } finally {
    await f.storage.close();
  }
});
test('смена общей версии после её чтения сохраняет согласованный старый снимок', async () => {
  const f = await contextFixture();
  try {
    const a = await f.put('a', 'вопрос');
    const next = await f.admin.append({
      kind: 'system_prompt',
      key: 'base',
      text: 'Другая версия',
      createdAt: 1,
      expectedHead: 1,
    });
    if (next.status !== 'created' || next.value.ref.area !== 'global') throw Error();
    const b = createContextBuilder({
      ...f.options,
      capabilities: async () => {
        await f.admin.selectSystemPrompt(next.value.ref as never, f.version.ref as never);
        return f.options.capabilities();
      },
    });
    const result = await b.prepare(f.work(a.id));
    if (result.kind !== 'ready') throw Error(result.kind);
    expect(result.metadata.version).toEqual(f.version.ref);
    expect(result.input.system.startsWith(f.version.text)).toBe(true);
    expect(result.input.system).not.toContain('Другая версия');
  } finally {
    await f.storage.close();
  }
});

test('справка о возможностях оплачивается из входного бюджета', async () => {
  const f = await contextFixture();
  try {
    const row = await f.put('request', 'Какой файл ты можешь сделать?');
    const help = 'Генерация рисунков в этом чате недоступна.';
    const plain = await f.builder.prepare(f.work(row.id));
    const withHelp = await createContextBuilder({ ...f.options, mediaHelp: () => help }).prepare(
      f.work(row.id),
    );
    if (plain.kind !== 'ready' || withHelp.kind !== 'ready') throw Error();
    expect(withHelp.input.system).toContain(help);
    expect(withHelp.metadata.estimatedTokens - plain.metadata.estimatedTokens).toBe(
      Buffer.byteLength('\n\n' + help),
    );
  } finally {
    await f.storage.close();
  }
});

test.each(['пикник', 'кино'])(
  'по первому запросу можно восстановить выбор Ани — %s',
  async (topic) => {
    const f = await contextFixture();
    try {
      const sasha = { authorName: 'Саша', isGroupChat: true };
      await f.put('private-park', 'пикник — пруд или бор', { ...sasha, userId: 'vk:one' });
      await f.put('private-cinema', 'кино — центр или вокзал', { ...sasha, userId: 'vk:two' });
      await f.put('private-anna', 'Второй вариант.', {
        isGroupChat: true,
        authorName: 'Аня',
        replyToMessageId: topic === 'пикник' ? 'private-park' : 'private-cinema',
      });
      const trigger = await f.put('private-trigger', 'Что выбрала Аня?');
      const ready = await f.builder.prepare(f.work(trigger.id));
      if (ready.kind !== 'ready') throw Error(ready.kind);
      const raw = ready.input.messages[0]!.text;
      expect(raw).not.toContain('private-');
      const { history } = JSON.parse(raw);
      expect(history[0].authorLabel).not.toEqual(history[1].authorLabel);
      expect(history[2].replyTo).toMatch(/^line\d+$/);
      expect(
        history.filter((row: { line?: string }) => row.line === history[2].replyTo),
      ).toMatchObject([{ text: expect.stringContaining(topic) }]);
      const dm = await f.builder.prepare(f.work(trigger.id, false));
      if (dm.kind !== 'ready') throw Error(dm.kind);
      expect(dm.input.messages.map((m) => m.text).join('')).not.toMatch(
        /"line"|"replyTo"|"authorLabel"/,
      );
    } finally {
      await f.storage.close();
    }
  },
);

test('вопрос Пенька, ответ в цитате и обе реплики о нём остаются связаны', async () => {
  const f = await contextFixture();
  try {
    await f.put('ask', 'Когда?', {
      role: 'assistant',
      userId: 'vk:bot',
      authorName: 'Пенёк',
      isGroupChat: true,
    });
    await f.put('quote', 'В восемь', { replyToMessageId: 'ask' });
    await f.put('one', 'Буду', { replyToMessageId: 'quote' });
    await f.put('two', 'Я тоже', { replyToMessageId: 'quote' });
    const trigger = await f.put('now', 'Что за время?', { replyToMessageId: 'quote' });
    const ready = await f.builder.prepare(f.work(trigger.id));
    if (ready.kind !== 'ready') throw Error(ready.kind);
    const { history, reply } = JSON.parse(ready.input.messages[0]!.text);
    expect(history[0]).toMatchObject({ bot: true, line: expect.stringMatching(/^line\d+$/) });
    expect(history[0]).not.toHaveProperty('authorLabel');
    expect(reply.replyTo).toBe(history[0].line);
    expect(reply.line).toBeDefined();
    expect(reply.line).not.toBe(history[0].line);
    expect(history.slice(1)).toMatchObject([{ replyTo: reply.line }, { replyTo: reply.line }]);
    expect(reply).not.toHaveProperty('authorLabel');
  } finally {
    await f.storage.close();
  }
});

test('отсутствующий родитель не подменяется чужим чатом, текстом или более поздней строкой', async () => {
  const f = await contextFixture();
  try {
    const other = scopeFor(f.storage, 'vk:other');
    await f.storage.messages.append(other, {
      chatId: other.chatId,
      messageId: 'absent',
      text: 'Другой чат',
      role: 'user',
      userId: 'vk:user',
      authorName: 'Саша',
      timestamp: 1,
    });
    await f.put('one', 'line1', { replyToMessageId: 'absent' });
    await f.put('two', 'Второй', { replyToMessageId: 'future' });
    await f.put('future', 'Кино');
    const trigger = await f.put('end', 'Что выбрали?', { replyToMessageId: 'absent' });
    const ready = await f.builder.prepare(f.work(trigger.id));
    if (ready.kind !== 'ready') throw Error(ready.kind);
    const text = ready.input.messages[0]!.text;
    expect(JSON.parse(text).reply).toEqual({ unavailable: true });
    expect(text).not.toMatch(/"replyTo"|"line"|Другой чат|absent|future/);
  } finally {
    await f.storage.close();
  }
});

import { mainInputMeter } from '../src/app/main-input-meter';
test('в трёх окнах история растёт по свободному месту для группы и лички, явный лимит сохраняется', async () => {
  const f = await contextFixture();
  try {
    const meter = (await mainInputMeter('deepseek-v4.1-flash', 128000))!;
    expect(meter).toBeDefined();
    for (let n = 0; n < 132; n++)
      await f.put('msg' + n, 'Обсуждение ' + n + ' план пятницы'.repeat(98));
    const current = await f.put('trigger', 'Что решили?');
    const sizes: number[] = [];
    for (const modelContextTokens of [32768, 65536, 128000]) {
      const builder = createContextBuilder({ ...f.options, meter, config: { modelContextTokens } });
      const r = await builder.prepare(f.work(current.id));
      if (r.kind !== 'ready') throw Error(r.kind);
      expect(r.meter).toBeDefined();
      expect(r.metadata.estimatedTokens).toBeGreaterThan(16000);
      expect(r.metadata.estimatedTokens + 4096).toBeLessThanOrEqual(modelContextTokens);
      expect(r.metadata.messageIds.length).toBeLessThanOrEqual(129);
      expect(r.metadata.scanned).toBeLessThanOrEqual(256);
      sizes.push(r.metadata.messageIds.length);
    }
    expect(sizes[0]).toBeLessThan(sizes[2]!);
    // Запрещённый маркер медиа переводит всё задание на прежний предел.
    const unsupported = await f.put('marker', 'Что означает <｜deepseek_image｜>?');
    const fallback = await createContextBuilder({
      ...f.options,
      meter,
      config: { modelContextTokens: 128000 },
    }).prepare(f.work(unsupported.id));
    if (fallback.kind !== 'ready') throw Error(fallback.kind);
    expect(fallback.meter).toBeUndefined();
    expect(fallback.metadata.estimatedTokens).toBeLessThanOrEqual(16000);
    for (const explicit of [false, true]) {
      const builder = createContextBuilder({
        ...f.options,
        meter,
        config: { modelContextTokens: 128000, ...(explicit && { inputBudgetTokens: 16000 }) },
      });
      const r = await builder.prepare(f.work(current.id, explicit));
      if (r.kind !== 'ready') throw Error(r.kind);
      if (explicit) {
        expect(r.meter).toBeUndefined();
        expect(r.metadata.estimatedTokens).toBeLessThanOrEqual(16000);
      } else {
        expect(r.meter).toBeDefined();
        expect(r.metadata.estimatedTokens).toBeGreaterThan(16000);
        expect(r.metadata.estimatedTokens + 4096).toBeLessThanOrEqual(128000);
      }
    }
  } finally {
    await f.storage.close();
  }
}, 15000);
