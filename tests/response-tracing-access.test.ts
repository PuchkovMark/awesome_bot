import { expect, test } from 'vitest';
import { authorizationFixture } from './helpers/authorization-fixture';
import { scopeFor } from './helpers/connection-scope';
import { createTraceDiagnostics } from '../src/core/response-tracing/diagnostics';
test('диагностика проверяет личность, актуальную роль, беседу и выключение в транзакции', async () => {
  const f = await authorizationFixture();
  try {
    const d = createTraceDiagnostics({ storage: f.storage, authorization: f.service });
    expect(await d.last(f.member)).toMatchObject({ allowed: false });
    expect(await d.last({ ...f.owner })).toMatchObject({ allowed: false, code: 'invalid_context' });
    await f.service.grant(
      f.owner,
      'vk:user',
      await f.service.confirmMembership(f.member.scope, 'vk:user'),
    );
    expect(await d.last(f.member)).toEqual({ allowed: true, value: null });
    const other = f.service.context({ scope: scopeFor(f.storage, 'vk:two'), userId: 'vk:user' });
    expect(await d.last(other)).toMatchObject({ allowed: false });
    await f.service.remove(f.owner, 'vk:user');
    expect(await d.last(f.member)).toMatchObject({ allowed: false });
    await f.service.grant(
      f.owner,
      'vk:user',
      await f.service.confirmMembership(f.member.scope, 'vk:user'),
    );
    await f.storage.chats.update(f.member.scope, { enabled: false });
    expect(await d.last(f.member)).toMatchObject({ allowed: false, code: 'disabled' });
    expect(await d.last(f.owner)).toEqual({ allowed: true, value: null });
  } finally {
    await f.close();
  }
});

test('только владелец получает причины пропуска и сведения о попытках по своему чату', async () => {
  const f = await authorizationFixture();
  const { queueBackend } = await import('../src/storage/queue-registry');
  const { queueConfig } = await import('../src/core/chat-queue/validation');
  const { queueMessage } = await import('./helpers/chat-queue');
  const { initialTrace } = await import('../src/storage/trace-store');
  const { replyObserver } = await import('../src/core/response-tracing/reply-observer');
  const d = createTraceDiagnostics({ storage: f.storage, authorization: f.service });
  const q = queueBackend(f.storage),
    scope = f.owner.scope;
  q.acquire('access', 30000, 1000);
  try {
    const config = queueConfig();
    const { admission } = q.admitRouted(
      'access',
      scope,
      {
        ...queueMessage(scope.chatId, 'one'),
        isGroupChat: true,
        senderBot: false,
        timestamp: Date.now(),
      },
      () => ({ route: null, reason: 'not_addressed' }),
      config,
    );
    if (admission.status !== 'not_needed') throw Error();
    const id = admission.messageId;
    expect(await d.routing(f.owner, id)).toMatchObject({
      allowed: true,
      value: { reason: 'not_addressed' },
    });
    expect(await d.routing({ ...f.owner }, id)).toMatchObject({ allowed: false });
    const other = f.service.context({
      scope: scopeFor(f.storage, 'vk:two'),
      userId: 'vk:owner',
      kind: 'owner',
    });
    expect(await d.routing(other, id)).toEqual({ allowed: true, value: null });
    await f.service.grant(f.owner, 'vk:user', await f.service.confirmMembership(scope, 'vk:user'));
    expect(await d.routing(f.member, id)).toEqual({ allowed: true, value: null });
    q.admit('access', scope, queueMessage(scope.chatId, 'two'), () => true, config);
    const w = q.take('access')!;
    q.finish('access', w, 'completed', {
      ...initialTrace(),
      diagnostics: replyObserver(8, null).finish(false),
    });
    expect(await d.get(f.owner, w.id)).toMatchObject({
      value: { payload: { diagnostics: { waitMs: 8 } } },
    });
    const admin = await d.last(f.member);
    expect(admin.allowed && admin.value?.payload).not.toHaveProperty('diagnostics');
    await f.service.remove(f.owner, 'vk:user');
    expect(await d.routing(f.member, id)).toMatchObject({ allowed: false });
  } finally {
    q.release('access');
    await f.close();
  }
});
