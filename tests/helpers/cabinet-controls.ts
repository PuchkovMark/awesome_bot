import type { CabinetTarget } from '../../src/contracts/cabinet-bot';
import { randomUUID } from 'node:crypto';
import {
  validControls,
  validOutcome,
  type ControlAction,
} from '../../src/contracts/cabinet-controls';
import { commandExecution } from '../../src/app/cabinet-command-execution';
import { installStarterPersonas } from '../../src/storage/catalog-admin';
import { openStorage, scopeFor } from './connection-scope';
import { cabinetOperations } from '../../src/app/cabinet-bot';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { createAuthorizationService } from '../../src/core/authorization/service';
export async function controlFixture(
  overrides: Partial<Parameters<typeof cabinetOperations>[0]> = {},
) {
  const storage = await openStorage(':memory:');
  const chatId = 'vk:2000000001' as const,
    actor = 'vk:11' as const,
    owner = 'vk:99' as const;
  const scope = scopeFor(storage, chatId);
  const target = { chatId, generation: scope.generation };
  await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 1 });
  const db = lifecycleBackend(storage).transaction(scope, (d) => d);
  db.prepare(
    "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?, 'explicit',1)",
  ).run(chatId, actor);
  const authorization = await createAuthorizationService({
    store: storage.authorization,
    config: { ownerId: owner, reasonMaxLength: 100, reasonRetentionDays: 5 },
  });
  installStarterPersonas(storage, 1);
  const call = cabinetOperations({
    execution: commandExecution(storage, () => true),
    storage,
    authorization,
    ownerId: owner,
    group: (id) => id.startsWith('vk:2000'),
    ...overrides,
  });
  const session = 'a'.repeat(43);
  function controls(view: 'owner' | 'local', room: CabinetTarget = target) {
    const user = view === 'owner' ? owner : actor;
    async function read() {
      const r = await call(
        user,
        { operation: view === 'owner' ? 'owner_controls' : 'local_controls', ...room },
        session,
      );
      if (!r.ok || !validControls(r.value)) throw Error('read failed');
      return r.value;
    }
    async function save(action: ControlAction, confirm = false, expected?: string) {
      const q = {
        ...room,
        action,
        requestId: randomUUID(),
        expected: expected ?? (await read()).token,
      };
      let ticket: string | null = null;
      if (confirm) {
        const prep = await call(
          user,
          { operation: view === 'owner' ? 'owner_prepare' : 'local_prepare', ...q, ticket },
          session,
        );
        if (!prep.ok || !validOutcome(prep.value) || !prep.value.proof)
          throw Error('prepare failed');
        ticket = prep.value.proof;
      }
      const r = await call(
        user,
        { operation: view === 'owner' ? 'owner_change' : 'local_change', ...q, ticket },
        session,
      );
      if (!r.ok || !validOutcome(r.value)) throw Error('command failed');
      return r.value.result;
    }
    return { read, save };
  }
  return {
    storage,
    authorization,
    call,
    actor,
    owner,
    db,
    scope,
    target,
    session,
    controls,
    ...controls('local'),
  };
}
