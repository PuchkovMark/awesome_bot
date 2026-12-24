import Database from 'better-sqlite3';
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { transfer, type TransferMode } from '../src/gateway/transfer';
import { openGatewayStore } from '../src/gateway/storage';
import { openOwnerRouting } from '../src/gateway/routing';
import { clearTransferredRoutes, privateBridgeDatabase } from '../src/storage/vk-private-bridge';
import { openStorage } from '../src/storage/index';
import { queueBackend } from '../src/storage/queue-registry';
import { storageFixture } from './helpers/storage-fixture';
import { ownerFixture } from './helpers/owner-vk-fixture';

async function fixture() {
  const dir = storageFixture();
  const gateway = join(dir.directory, 'gateway.sqlite');
  const bundle = join(dir.directory, 'stage.json');
  const f = await ownerFixture(dir.path);
  const db = new Database(dir.path);
  try {
    db.exec(`INSERT INTO poll_checkpoints VALUES('vk','314','0000009007199254740993',14);
 INSERT INTO poll_command_receipts VALUES('vk','vk:73','44');
 INSERT INTO chat_connections(chat_id,generation,revision,state,established) VALUES('vk:2000000001',1,0,'active',1);
 INSERT INTO connection_poll_gaps VALUES('vk:2000000001',1);`);
    await f.router.notify(f.epoch, {
      id: 'n',
      thread: 'branch',
      question: 'q',
      title: 'Работа',
      text: 'Закрытый ответ',
    });
    f.ready.harness = false;
    const { m } = await f.send('Личное сообщение', undefined, 421);
    const expired = await f.send('Просрочено');
    db.prepare('UPDATE vk_owner_routes SET expires=? WHERE cmid=?').run(
      Date.now() - 1,
      expired.m.cmid,
    );
    const deadline = f.store.owner.get(m.cmid)!.expires;
    const declined = await f.send('Отказ');
    await f.send('Нет', f.sent.at(-1));
    const request = (mode: TransferMode, group = 314, peer = 73) =>
      transfer(
        mode,
        mode === 'export' || mode === 'release' ? dir.path : gateway,
        bundle,
        group,
        peer,
      );
    return {
      dir,
      gateway,
      bundle,
      request,
      m,
      f,
      deadline,
      expired: expired.m,
      declined: declined.m,
    };
  } finally {
    db.close();
    await f.close();
  }
}

test('Переносит только служебные данные и не открывает приём до сверки', async () => {
  const { dir, gateway, bundle, request, f, m, deadline, expired, declined } = await fixture();
  try {
    expect(() => request('export', 900)).toThrow();
    expect(() => request('export', 314, 72)).toThrow();
    const digest = request('export');
    expect(request('export')).toBe(digest);
    expect(statSync(bundle).mode & 0o777).toBe(0o600);
    expect(readFileSync(bundle, 'utf8')).not.toMatch(
      /Закрытый|Личное|Личный файл|https:|Работа|messages|poll_command_receipts/,
    );
    const prior = await openStorage(dir.path);
    try {
      expect(() => queueBackend(prior).acquire('old', 1000, 300)).toThrow();
    } finally {
      await prior.close();
    }
    expect(() => request('import', 1)).toThrow();
    expect(request('import')).toBe(digest);
    expect(request('import')).toBe(digest);
    expect(() => openGatewayStore(gateway, 314)).toThrow();
    const packet = readFileSync(bundle);
    unlinkSync(bundle);
    expect(() => request('verify')).toThrow();
    expect(() => openGatewayStore(gateway, 314)).toThrow();
    const forged = JSON.parse(packet.toString());
    forged.data.routes.vk_owner_parts = [];
    writeFileSync(bundle, JSON.stringify(forged), { mode: 0o600 });
    expect(() => request('verify')).toThrow();
    writeFileSync(bundle, packet);
    expect(request('verify')).toBe(digest);
    expect(existsSync(bundle)).toBe(false);
    expect(request('verify')).toBe(digest);
    expect(request('verify')).toBe(digest);
    expect(() => request('verify', 314, 72)).toThrow();
    expect(() => request('verify', 315)).toThrow();
    writeFileSync(bundle, packet, { mode: 0o600 });
    expect(() => request('verify')).toThrow();
    unlinkSync(bundle);
    const service = openGatewayStore(gateway, 314);
    try {
      expect(service.checkpoint.position).toBe('0000009007199254740993');
      expect(service.db.prepare('SELECT gap FROM gateway_stream').pluck().get()).toBe(1);
      const store = privateBridgeDatabase(service.db, 314, 73);
      expect(store.link()?.epoch).toBe(f.epoch);
      expect(store.owner.get(m.cmid)).toMatchObject({ step: 'offer', expires: deadline });
      expect(store.owner.get(declined.cmid)?.step).toBe('cancelled');
      expect(store.owner.author(f.epoch, f.sent[0]!.conversation_message_id)).toMatchObject({
        role: 'codex',
        thread: 'branch',
        question: 'q',
      });
      const routing = await openOwnerRouting({
        db: service.db,
        community: 314,
        peer: 73,
        api: f.api,
        signal: new AbortController().signal,
        botReady: () => true,
      });
      try {
        routing.resume();
        expect(await routing.route(f.incoming('Да', f.sent[2]))).toBeUndefined();
        expect(store.owner.get(expired.cmid)?.step).toBe('cancelled');
        const original = await routing.route(f.incoming('Да', f.sent[1]));
        expect(original).toMatchObject({
          ownerRouted: true,
          text: 'Личное сообщение',
          cmid: m.cmid,
        });
        expect(original?.attachments[0]?.reference).toBe('73:421');
      } finally {
        await routing.close();
      }
      expect(() => request('rollback')).toThrow();
      service.db.exec('UPDATE gateway_stream SET received=1');
    } finally {
      service.close();
    }
    expect(() => request('rollback')).toThrow();
    const penek = await openStorage(dir.path);
    try {
      clearTransferredRoutes(penek, 314, 73);
      const check = new Database(dir.path, { readonly: true });
      try {
        for (const table of [
          'vk_owner_parts',
          'vk_private_links',
          'vk_owner_routes',
          'vk_private_routes',
          'vk_private_deliveries',
        ])
          expect(
            check
              .prepare('SELECT COUNT(*) FROM ' + table)
              .pluck()
              .get(),
          ).toBe(0);
        expect(
          check.prepare("SELECT position FROM poll_checkpoints WHERE platform='vk'").pluck().get(),
        ).toBeNull();
        expect(check.prepare('SELECT COUNT(*) FROM poll_command_receipts').pluck().get()).toBe(1);
        queueBackend(penek).acquire('new', 3000, 300);
        queueBackend(penek).release('new');
      } finally {
        check.close();
      }
    } finally {
      await penek.close();
    }
  } finally {
    dir.cleanup();
  }
});

test('Пока новых событий нет, возврат блокирует новый приём и освобождает только прежний', async () => {
  const { dir, gateway, request } = await fixture();
  try {
    request('export');
    request('import');
    request('verify');
    request('rollback');
    expect(() => openGatewayStore(gateway, 314)).toThrow();
    expect(() => request('verify')).toThrow();
    request('release');
    const source = await openStorage(dir.path);
    try {
      const queue = queueBackend(source);
      queue.acquire('old', 3000, 300);
      expect(queue.pollCheckpoint('old', 'vk', '314').position).toBe('0000009007199254740993');
      expect(() => request('export')).toThrow();
      queue.release('old');
    } finally {
      await source.close();
    }
  } finally {
    dir.cleanup();
  }
});

test('Отзыв до импорта не воскрешается. Отзыв после включения блокирует возврат', async () => {
  const { dir, gateway, request } = await fixture();
  try {
    const source = new Database(dir.path);
    try {
      privateBridgeDatabase(source, 314, 73).detach();
    } finally {
      source.close();
    }
    request('export');
    request('import');
    request('verify');
    const service = openGatewayStore(gateway, 314);
    try {
      const store = privateBridgeDatabase(service.db, 314, 73);
      expect(store.link()?.epoch).toBeNull();
      expect(store.owner.pending()).toEqual([]);
      const code = store.issue().code;
      store.decide({ text: code, authorId: 73, peerId: 73, cmid: 200, plain: true }, true);
      store.detach();
    } finally {
      service.close();
    }
    expect(() => request('verify')).toThrow();
    expect(() => request('rollback')).toThrow();
  } finally {
    dir.cleanup();
  }
});
