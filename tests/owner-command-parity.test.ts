import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { storageFixture } from './helpers/storage-fixture';
import { openStorage } from '../src/storage/index';
import { ownerCommandsStore } from '../src/storage/owner-command-store';
import { supervisorFixture, socketCall } from './helpers/bot-service';
import { expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { personalDataStore } from '../src/storage/personal-data-store';
import { parseServiceRequest } from '../src/contracts/bot-service';
import { disclosureStore } from '../src/storage/chat-disclosure-store';
import { fixture, chat, peer, ownerId, until } from './helpers/application-response-fixture';
import type { ServiceHandler, ServiceReply } from '../src/contracts/bot-service';

async function setup(options: Parameters<typeof fixture>[0] = {}) {
  let handler: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    ...options,
    bindService(fn) {
      handler = fn;
      return () => {};
    },
  });
  const sockets = await supervisorFixture(3500, true);
  const client = new Client({ name: 'owner-118-parity', version: '1' });
  const closeApp = app.close;
  app.close = async (expected) => {
    try {
      await client.close();
    } finally {
      try {
        await sockets.close();
      } finally {
        await closeApp(expected);
      }
    }
  };
  try {
    await sockets.attach(handler);
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('ops/openclaw/mcp/server.mjs'), sockets.path],
        stderr: 'pipe',
      }),
    );
    const call: ServiceHandler = async (req) => {
      if (req.operation.startsWith('operator_'))
        return (await socketCall(sockets.operatorPath, req)) as ServiceReply;
      const { operation, ...args } = req;
      const result = await client.callTool({ name: operation, arguments: args });
      return result.isError
        ? (result.structuredContent as ServiceReply)
        : { ok: true, value: result.structuredContent };
    };
    return { app, call, client };
  } catch (error) {
    await app.close();
    throw error;
  }
}
async function nextCard(call: ServiceHandler) {
  const next = await call({ operation: 'operator_next' });
  expect(next).toMatchObject({ ok: true, value: { card: { ticket: expect.any(String) } } });
  const { ticket, requestId } = (next as { value: { card: { ticket: string; requestId: string } } })
    .value.card;
  return { ticket, requestId };
}

test('выдача и снятие прав одинаковы в обоих каналах, причина отзыва доступна только терминалу', async () => {
  const { app, call } = await setup();
  try {
    app.setMembers([73, 41, 57]);
    const target = { chatId: chat, generation: app.scope.generation };
    const userId = 'vk:41';
    const bases = (id: string) =>
      app.db
        .prepare('SELECT basis FROM bot_admin_grants WHERE chat_id=? AND user_id=? ORDER BY basis')
        .pluck()
        .all(chat, id);
    app.submit(`/назначить-админа ${chat}@${target.generation} ${userId}`, 73, undefined, 73);
    await until(() => expect(bases(userId)).toContain('explicit'));
    expect(
      await call({ operation: 'remove_admin', ...target, userId, requestId: 'remove' }),
    ).toMatchObject({ ok: true, value: { allowed: true } });
    expect(bases(userId)).toEqual([]);
    expect(
      await call({ operation: 'grant_admin', ...target, userId, requestId: 'grant' }),
    ).toMatchObject({
      ok: true,
      value: { allowed: true, text: expect.stringContaining('назначение выдано') },
    });
    expect(bases(userId)).toEqual(['explicit']);
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:57', basis: 'creator', grantedAt: 1, grantedBy: null }),
    );
    const revoke = {
      operation: 'prepare_admin_revoke',
      ...target,
      userId: 'vk:57',
      requestId: 'revoke',
    } as const;
    expect(await call(revoke)).toMatchObject({ value: { state: 'pending' } });
    const claim = await nextCard(call);
    await call({ ...claim, operation: 'operator_shown' });
    const reason = 'закрытая тестовая причина';
    expect(
      await call({ ...claim, operation: 'operator_decide', decision: 'once', reason }),
    ).toMatchObject({ value: { allowed: true } });
    expect(bases('vk:57')).toEqual([]);
    expect(JSON.stringify(await call(revoke))).not.toContain(reason);
    expect(
      await call({ operation: 'admin_audit', ...target, userId: 'vk:57', requestId: 'audit' }),
    ).toMatchObject({ value: { state: 'pending' } });
    const audit = await nextCard(call);
    expect(await call({ ...audit, operation: 'operator_shown' })).toMatchObject({
      value: { text: expect.stringContaining(reason) },
    });
    await call({ ...audit, operation: 'operator_ack' });
    expect(await call({ operation: 'owner_request_status', key: 'audit' })).toMatchObject({
      value: { state: 'delivered' },
    });
    expect(
      await call({
        operation: 'restore_admin_rights',
        ...target,
        userId: 'vk:57',
        requestId: 'restore',
      }),
    ).toMatchObject({ value: { allowed: true } });
    expect(JSON.stringify(app.sends)).not.toContain(reason);
  } finally {
    await app.close();
  }
});

test('восстановление сохраняет источник и принимает одну квитанцию в терминале', async () => {
  const { app, call } = await setup();
  try {
    app.setMembers([73, 41]);
    const target = { chatId: chat, generation: app.scope.generation };
    app.db.prepare('DELETE FROM bot_admin_grants WHERE chat_id=?').run(chat);
    expect(await call({ operation: 'missing_admins' })).toMatchObject({ ok: true });
    const req = {
      operation: 'recover_admin',
      ...target,
      userId: 'vk:41',
      requestId: 'recover',
    } as const;
    const first = await call(req);
    expect(first).toMatchObject({
      ok: true,
      value: { operationId: expect.any(Number), delivery: 'pending_delivery' },
    });
    const id = (first as { value: { operationId: number } }).value.operationId;
    expect(await call(req)).toEqual(first);
    await call({ operation: 'retry_recovery', operationId: id, requestId: 'retry' });
    const receipt = await nextCard(call);
    await call({ ...receipt, operation: 'operator_shown' });
    await call({ ...receipt, operation: 'operator_ack' });
    expect(
      app.db
        .prepare(
          'SELECT source,state,receipt FROM admin_recovery_operations WHERE owner_id=? AND id=?',
        )
        .get(ownerId, id),
    ).toMatchObject({ source: 'tui', state: 'delivered', receipt: expect.any(String) });
    expect(
      await call({ operation: 'retry_recovery', operationId: id, requestId: 'again' }),
    ).toMatchObject({ value: { delivery: 'delivered' } });
  } finally {
    await app.close();
  }
});

test('Выгрузка VK и локальный файл содержат одни данные, подтверждение требует свежего снимка', async () => {
  let vkFile: Buffer | undefined;
  const { app, call } = await setup({
    upload: async (_, bytes) => {
      vkFile = Buffer.from(bytes);
      return 'doc1_2';
    },
  });
  try {
    const neighbor = await app.connectGroup(peer + 1);
    await app.journaled(app.submit('Личное число 118', 73));
    await app.journaled(app.submit('Чужая запись', 41));
    app.submit('Только в соседней', 73, undefined, peer + 1);
    await until(async () =>
      expect(
        (await app.storage.messages.list(neighbor, { limit: 10 })).some(
          (m) => m.text === 'Только в соседней',
        ),
      ).toBe(true),
    );
    app.submit('/мои-данные ' + chat, 73, undefined, 73);
    await until(() => expect(app.filesSent.length).toBe(1));
    const req = {
      operation: 'personal_export',
      chatId: chat,
      generation: app.scope.generation,
      requestId: 'export',
    } as const;
    expect(await call(req)).toMatchObject({ value: { state: 'pending' } });
    const claim = await nextCard(call);
    const manifest = (
      (await call({ ...claim, operation: 'operator_shown' })) as {
        value: { hash: string; size: number };
      }
    ).value;
    expect(
      parseServiceRequest({
        ...claim,
        operation: 'operator_chunk',
        hash: manifest.hash,
        offset: 0,
      }),
    ).toBeUndefined();
    const chunk = await call({
      ...claim,
      operation: 'operator_chunk',
      hash: manifest.hash,
      offset: 0,
    });
    const bytes = Buffer.from((chunk as { value: { data: string } }).value.data, 'base64');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.hash);
    expect(bytes.equals(vkFile!)).toBe(true);
    expect(bytes.toString()).toContain('Личное число 118');
    expect(bytes.toString()).not.toMatch(/Чужая запись|Только в соседней/u);
    expect(await call({ ...claim, operation: 'operator_ack', hash: manifest.hash })).toMatchObject({
      value: { state: 'delivered' },
    });
    expect(await call(req)).toMatchObject({ value: { state: 'delivered' } });
    expect(await call({ ...req, requestId: 'closed' })).toMatchObject({
      value: { state: 'pending' },
    });
    const other = await nextCard(call);
    const old = (
      (await call({ ...other, operation: 'operator_shown' })) as { value: { hash: string } }
    ).value.hash;
    const privacy = personalDataStore(app.storage);
    expect(
      app.db
        .prepare("SELECT delivered FROM personal_exports WHERE event LIKE 'tui/%' ORDER BY rowid")
        .pluck()
        .all(),
    ).toEqual([1, 0]);
    const deletion = privacy.requestDeletion(app.scope, ownerId, 'vk-request', Date.now());
    expect(privacy.confirmDeletion(app.scope, ownerId, deletion.code, Date.now())).toBe(true);
    expect(
      await call({ ...other, operation: 'operator_chunk', offset: 0, hash: old }),
    ).toMatchObject({ error: 'stale_request' });
    expect(await call({ ...other, operation: 'operator_ack', hash: old })).toMatchObject({
      error: 'stale_request',
    });
  } finally {
    await app.close();
  }
});

test('граница очистки сохраняет новые сообщения, соседний чат и срок от запроса', async () => {
  const { app, call } = await setup();
  try {
    const neighbor = await app.connectGroup(peer + 1);
    await app.journaled(app.submit('До запроса'));
    app.submit('Соседняя запись', 41, undefined, peer + 1);
    await until(async () =>
      expect(
        (await app.storage.messages.list(neighbor, { limit: 20 })).some(
          (m) => m.text === 'Соседняя запись',
        ),
      ).toBe(true),
    );
    const req = {
      operation: 'prepare_history_clear',
      chatId: chat,
      generation: app.scope.generation,
      requestId: 'clear',
    } as const;
    await call(req);
    const claim = await nextCard(call);
    await call({ ...claim, operation: 'operator_shown' });
    await app.journaled(app.submit('После запроса'));
    const choice = { ...claim, operation: 'operator_decide', decision: 'once' } as const;
    const reply = await call(choice);
    expect(reply).toMatchObject({ value: { state: 'confirmed' } });
    expect(await call(choice)).toEqual(reply);
    const visible = (await app.storage.messages.list(app.scope, { limit: 20 })).map((m) => m.text);
    expect(visible).toContain('После запроса');
    expect(visible).not.toContain('До запроса');
    expect((await app.storage.messages.list(neighbor, { limit: 20 })).map((m) => m.text)).toContain(
      'Соседняя запись',
    );
    await call({ ...req, requestId: 'late' });
    const late = await nextCard(call);
    expect(
      app.db
        .prepare("SELECT expires_at FROM owner_command_requests WHERE request_key='late'")
        .pluck()
        .get(),
    ).toBe(app.start + 300000);
    app.db
      .prepare("UPDATE owner_command_requests SET expires_at=? WHERE request_key='late'")
      .run(app.start);
    expect(await call({ ...late, operation: 'operator_shown' })).toMatchObject({
      error: 'stale_request',
    });
  } finally {
    await app.close();
  }
});

test('удаление, отключение профиля и разбор упоминания ограничены участником и поколением', async () => {
  const { app, call } = await setup({ profileNotice: 'Тестовое уведомление' });
  try {
    const neighbor = await app.connectGroup(peer + 1);
    await app.journaled(app.submit('Запись владельца', 73));
    const messageId = app.submit('Разбор записи', 41);
    await app.journaled(messageId);
    app.submit('Соседняя запись владельца', 73, undefined, peer + 1);
    const privacy = personalDataStore(app.storage);
    await until(() => expect(privacy.hasData(neighbor, ownerId)).toBe(true));
    const target = { chatId: chat, generation: app.scope.generation };
    expect(
      await call({ operation: 'disable_profile', ...target, requestId: 'disable' }),
    ).toMatchObject({ value: { text: expect.stringContaining('отключено') } });
    expect(privacy.profileAllowed(neighbor, ownerId, Date.now() + 1)).toBe(true);
    expect(privacy.profileAllowed(app.scope, ownerId, Date.now() + 1)).toBe(false);
    const req = { operation: 'prepare_personal_deletion', ...target, requestId: 'delete' } as const;
    await call({ ...req, requestId: 'cancel' });
    const cancel = await nextCard(call);
    await call({ ...cancel, operation: 'operator_shown' });
    expect(
      await call({ ...cancel, operation: 'operator_decide', decision: 'cancel' }),
    ).toMatchObject({ value: { state: 'cancelled' } });
    expect(await call(req)).toMatchObject({ value: { state: 'pending' } });
    const code = app.db
      .prepare('SELECT code FROM personal_deletions ORDER BY rowid DESC LIMIT 1')
      .pluck()
      .get() as string;
    expect(privacy.deletionScope(ownerId, code)).toBeUndefined();
    expect(privacy.confirmDeletion(app.scope, ownerId, code, Date.now())).toBe(false);
    const deleting = await nextCard(call);
    await call({ ...deleting, operation: 'operator_shown' });
    expect(
      await call({ ...deleting, operation: 'operator_decide', decision: 'once' }),
    ).toMatchObject({ value: { state: 'confirmed' } });
    expect(await call({ operation: 'deletion_status', ...target })).toMatchObject({
      value: { text: privacy.status(app.scope, ownerId, Date.now()) },
    });
    const report = {
      operation: 'report_mention',
      ...target,
      messageId,
      requestId: 'mention',
    } as const;
    expect(await call(report)).toMatchObject({ ok: true });
    expect(await call({ operation: 'disputed_records', ...target })).toMatchObject({
      value: { messages: [String(messageId)] },
    });
    expect(
      await call({
        operation: 'resolve_dispute',
        ...target,
        messageId,
        decision: 'keep',
        requestId: 'resolve',
      }),
    ).toMatchObject({ value: { text: 'Решение сохранено.' } });
    await call(report);
    expect(privacy.disputed(app.scope)).toEqual([]);
    expect(privacy.disputed(neighbor)).toEqual([]);
    expect((await app.storage.messages.list(neighbor, { limit: 20 })).map((m) => m.text)).toContain(
      'Соседняя запись владельца',
    );
  } finally {
    await app.close();
  }
});

test('текст уведомления имеет единый предел в байтах и повтор не создаёт версию', async () => {
  const { app, call } = await setup({ profileNotice: 'Изначальное уведомление' });
  try {
    const text = 'ы'.repeat(1024);
    const req = { operation: 'update_notice', text, requestId: 'notice' } as const;
    expect(parseServiceRequest({ ...req, text: text + 'ы' })).toBeUndefined();
    expect(parseServiceRequest(req)).toEqual(req);
    const initial = disclosureStore(app.storage).latest()!.version;
    const results = await Promise.all([call(req), call(req)]);
    expect(results[0]).toMatchObject({ value: { version: initial + 1 } });
    expect(results[1]).toEqual(results[0]);
    expect(await call(req)).toEqual(results[0]);
    expect(disclosureStore(app.storage).latest()).toMatchObject({
      version: initial + 1,
      profileNotice: text,
      requiredVersion: initial + 1,
    });
  } finally {
    await app.close();
  }
});

test('два одинаковых диалога выдают одинаковые ответы лички VK и stdio MCP на управление, справку и объяснение', async () => {
  type Scenario = { vk: string; name: string; args?: Record<string, unknown>; mutation?: boolean };
  const cases: Scenario[] = [
    { vk: '/настройки', name: 'chat_settings' },
    { vk: '/тихие-часы', name: 'chat_settings' },
    ...[
      ['/режим', 'mode'],
      ['/тихие-часы # справка', 'quiet'],
      ['/приветствие', 'greeting'],
      ['/приглашение', 'invitation'],
      ['/продлить-паузу', 'extend'],
    ].map(([vk, topic]) => ({ vk: vk!, name: 'chat_setting_help', args: { topic } })),
    ...[
      ['активный', 'active'],
      ['молчаливый', 'silent'],
      ['нормальный', 'normal'],
    ].map(([label, mode]) => ({
      vk: '/режим # ' + label,
      name: 'set_chat_mode',
      args: { mode },
      mutation: true,
    })),
    {
      vk: '/тихие-часы # 22:15–08:20',
      name: 'set_quiet_hours',
      args: { interval: '22:15-08:20' },
      mutation: true,
    },
    {
      vk: '/тихие-часы # выкл',
      name: 'set_quiet_hours',
      args: { interval: 'off' },
      mutation: true,
    },
    ...[
      ['/приветствие', 'set_greeting'],
      ['/приглашение', 'set_invitation'],
    ].flatMap(([vk, name]) =>
      [true, false].map((enabled) => ({
        vk: vk + ' # ' + (enabled ? 'вкл' : 'выкл'),
        name: name!,
        args: { enabled },
        mutation: true,
      })),
    ),
    { vk: '/продлить-паузу # 5', name: 'extend_pause', args: { minutes: 5 }, mutation: true },
    { vk: '/отключить-самостоятельные-реплики', name: 'disable_initiative', mutation: true },
    { vk: '/выключить-бота', name: 'set_chat_enabled', args: { enabled: false }, mutation: true },
    { vk: '/включить-бота', name: 'set_chat_enabled', args: { enabled: true }, mutation: true },
    { vk: '/Почему ты так ответил', name: 'explain_reply' },
    { vk: '/настройки', name: 'chat_settings' },
  ];
  const baselines: string[] = [];
  const states: unknown[] = [];
  async function scoped(mode: 'vk' | 'mcp') {
    const { app, client } = await setup({ profileNotice: 'Тестовое уведомление' });
    try {
      const target = { chatId: chat, generation: app.scope.generation };
      const binding = chat + '@' + target.generation;
      for (const [index, scenario] of cases.entries()) {
        if (mode === 'vk') {
          const before = app.sends.length;
          const message = scenario.vk.includes('#')
            ? scenario.vk.replace('#', binding)
            : scenario.vk + ' ' + binding;
          app.submit(message, 73, undefined, 73);
          await until(() =>
            expect(
              app.sends.slice(before).some((m) => m.peer_id === 73),
              message,
            ).toBe(true),
          );
          baselines.push(
            app.sends
              .slice(before)
              .filter((m) => m.peer_id === 73)
              .at(-1)!.text,
          );
        } else {
          const tool = {
            name: scenario.name,
            arguments: {
              ...target,
              ...scenario.args,
              ...(scenario.mutation && { requestId: 'case-' + index }),
            },
          };
          const response = (await client.callTool(tool)).structuredContent;
          expect(response, scenario.vk).toMatchObject({ text: baselines[index] });
          if (scenario.mutation)
            expect((await client.callTool(tool)).structuredContent).toEqual(response);
        }
        const state = app.db.prepare('SELECT * FROM chat_controls WHERE chat_id=?').get(chat);
        if (mode === 'vk') states.push(state);
        else expect(state, scenario.vk).toEqual(states[index]);
      }
    } finally {
      await app.close();
    }
  }
  await scoped('vk');
  await scoped('mcp');
}, 30000);

test('восстановление из копии сохраняет подтверждённое удаление TUI и закрывает старую карточку', async () => {
  const files = storageFixture();
  let app: Awaited<ReturnType<typeof fixture>> | undefined;
  const backup = (action: string) => {
    const result = spawnSync(process.execPath, [resolve('dist/app/cli.js'), 'backup', action], {
      cwd: files.directory,
      env: { DATABASE_PATH: files.path, MESSAGE_RETENTION_DAYS: '30' },
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true });
  };
  try {
    const setupResult = await setup({ files, startAt: Date.now() });
    app = setupResult.app;
    const { call } = setupResult;
    await app.journaled(app.submit('Удаление после снимка', 73));
    const target = { chatId: chat, generation: app.scope.generation };
    backup('create');
    await call({ operation: 'prepare_personal_deletion', ...target, requestId: 'after-backup' });
    const claim = await nextCard(call);
    await call({ ...claim, operation: 'operator_shown' });
    expect(await call({ ...claim, operation: 'operator_decide', decision: 'once' })).toMatchObject({
      value: { state: 'confirmed' },
    });
    await call({ operation: 'prepare_history_clear', ...target, requestId: 'open-card' });
    await app.close();
    app = undefined;
    backup('restore');
    const restored = await openStorage(files.path);
    try {
      const store = ownerCommandsStore(restored);
      expect(store.get(ownerId, 'open-card')).toMatchObject({
        state: 'stale',
        card: null,
        ticket: null,
      });
      expect(JSON.parse(store.get(ownerId, 'after-backup')!.result!)).toMatchObject({
        value: { state: 'confirmed' },
      });
    } finally {
      await restored.close();
    }
  } finally {
    await app?.close();
    files.cleanup();
  }
}, 30000);

test('отзыв из VK закрывает устаревшую карточку, повтор аудита соблюдает срок причины', async () => {
  const { app, call } = await setup();
  try {
    const target = { chatId: chat, generation: app.scope.generation, userId: 'vk:57' as const };
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: target.userId, basis: 'creator', grantedAt: Date.now(), grantedBy: null }),
    );
    await call({ operation: 'prepare_admin_revoke', ...target, requestId: 'first' });
    const card = await nextCard(call);
    await call({ ...card, operation: 'operator_shown' });
    const text = 'Закрытая причина из VK';
    app.submit(
      '/отозвать-админа ' + chat + '@' + target.generation + ' ' + target.userId + ' ' + text,
      73,
      undefined,
      73,
    );
    const audit = () =>
      app.db
        .prepare('SELECT reason FROM bot_admin_revocation_audit WHERE chat_id=? AND user_id=?')
        .pluck()
        .get(chat, target.userId);
    await until(() => expect(audit()).toBe(text));
    expect(
      await call({
        ...card,
        operation: 'operator_decide',
        decision: 'once',
        reason: 'Позднее нажатие',
      }),
    ).toMatchObject({ error: 'stale_request' });
    await call({ operation: 'admin_audit', ...target, requestId: 'see' });
    const view = await nextCard(call);
    expect(await call({ ...view, operation: 'operator_shown' })).toMatchObject({
      value: { text: expect.stringContaining(text) },
    });
    app.db
      .prepare('UPDATE bot_admin_revocations SET revoked_at=1 WHERE chat_id=? AND user_id=?')
      .run(chat, target.userId);
    expect(await call({ ...view, operation: 'operator_shown' })).toMatchObject({
      value: { text: expect.stringContaining('Срок хранения причины истёк') },
    });
    await call({ ...view, operation: 'operator_ack' });
    expect(
      JSON.stringify(await call({ operation: 'owner_request_status', key: 'see' })),
    ).not.toContain(text);
  } finally {
    await app.close();
  }
});
