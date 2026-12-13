import { expect, test } from 'vitest';
import { contextFixture, contextCapabilities } from './helpers/context';
import { formatEnvironment } from '../src/core/context/environment';
import { contextConfig } from '../src/core/context/config';
for (const platform of ['test-a', 'test-b'] as const)
  test(`реальный сборщик получает текущую платформу ${platform}, а unknown не становится правом`, async () => {
    const f = await contextFixture(`${platform}:ctx`);
    try {
      const a = await f.put('a', 'вопрос');
      const r = await f.builder.prepare(f.work(a.id));
      if (r.kind !== 'ready') throw Error(r.kind);
      expect(r.input.system).toContain(`"platform":"${platform}"`);
      expect(r.input.system).toContain('"directMessage":"unknown"');
      expect(r.input.system).not.toContain(f.scope.chatId);
    } finally {
      await f.storage.close();
    }
  });
test('UTC и таймзона чата различают дату, active в личке имеет normal', () => {
  const input = {
    now: Date.parse('2026-11-21T23:00:00Z'),
    timezone: 'Europe/Moscow',
    platform: 'test-a',
    capabilities: contextCapabilities('test-a:ctx'),
    route: { kind: 'direct_message', mode: 'active', isGroupChat: false },
  } as const;
  const env = JSON.parse(formatEnvironment(input));
  expect(env.utc).toBe('2026-11-21T23:00:00.000Z');
  expect(env.local).toContain('22.11.2026');
  expect(env.mode).toBe('normal');
  expect(JSON.parse(formatEnvironment({ ...input, timezone: 'UTC' })).local).toContain(
    '21.11.2026',
  );
});

test('связи групповых реплик помещаются в резерв и не требуют немедленной инициативы', () => {
  const platform = 'x'.repeat(32);
  const input = {
    now: Date.UTC(2026, 11, 14, 4),
    timezone: 'America/North_Dakota/New_Salem',
    platform,
    capabilities: {
      ...contextCapabilities(`${platform}:ctx`),
      support: {
        send: 'supported',
        typing: 'unsupported',
        reply: 'supported',
        getUserName: 'unsupported',
        adminInfo: 'unsupported',
        membershipEvents: 'unsupported',
        directMessage: 'unsupported',
      },
      textFormats: ['plain', 'markdown', 'html'],
      maxMessageLength: { value: Number.MAX_SAFE_INTEGER, unit: 'unicodeCodePoints' },
    },
  } as const;
  const reserve = contextConfig({ modelContextTokens: 16000 }).environmentReserveTokens;
  for (const kind of ['mention', 'initiative'] as const) {
    const env = formatEnvironment({
      ...input,
      route: {
        kind,
        mode: 'active',
        isGroupChat: true,
        ...(kind === 'initiative' && { cause: 'group_reply_gate' as const }),
      },
    });
    expect(Buffer.byteLength(env)).toBeLessThanOrEqual(reserve);
    expect(JSON.parse(env).replies).toContain('replyTo указывает на line родителя');
    expect(env.includes('отвечай сразу')).toBe(kind === 'mention');
  }
});
