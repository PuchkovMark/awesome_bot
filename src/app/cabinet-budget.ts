import type { CabinetBalance, CabinetQuery, CabinetResult } from '../contracts/cabinet-bot';
import type { UserId, ConnectionScope } from '../contracts/index';
import { createTokenBudgetAdministration } from '../core/chat-limits/token-budget-administration';
import type { createAuthorizationService } from '../core/authorization/service';
import { tokenBudgetDefaults } from '../storage/token-budget-read';
import { imageQuotaOverview } from '../storage/image-generation-store';
import { ownerCommandsStore, ownerOutcome } from '../storage/owner-command-store';
import type { Storage } from '../storage/types';
import { lifecycleBackend } from '../storage/lifecycle-store';

export function cabinetBudgets(options: {
  storage: Storage;
  authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  group: (chatId: ConnectionScope['chatId']) => boolean;
  execution?: import('./cabinet-command-execution').CommandExecution;
  clock?: () => number;
}) {
  const budget = createTokenBudgetAdministration({
    storage: options.storage,
    authorization: options.authorization,
    isGroupChat: options.group,
    ...(options.clock && { now: options.clock }),
  });
  const store = ownerCommandsStore(options.storage);
  return async (
    owner: UserId,
    query: Extract<CabinetQuery, { operation: 'budget' | 'set_budget' }>,
  ): Promise<CabinetResult> => {
    const group = options.group(query.chatId);
    const scope = lifecycleBackend(options.storage).current(query.chatId);
    if (scope.generation !== query.generation) return { ok: false, error: 'stale_request' };
    const ctx = options.authorization.context({ kind: 'owner', userId: owner, scope });
    if (query.operation === 'budget') {
      const data = await budget.read(ctx);
      if (!data.allowed) return { ok: false, error: 'forbidden' };
      const { period, total, initiative } = data.value;
      const defaults = tokenBudgetDefaults(group, data.value.people);
      const convert = (v: typeof total, defaultLimit: bigint): CabinetBalance => ({
        defaultLimit: String(defaultLimit),
        limit: String(v.limit),
        remaining: String(v.remaining),
        confirmed: String(v.confirmed),
        reserved: String(v.reserved),
        incompleteAttempts: v.incompleteAttempts,
      });
      return {
        ok: true,
        value: {
          period,
          total: { ...convert(total, defaults.total), configured: data.configured.total },
          initiative: initiative
            ? {
                ...convert(initiative, defaults.initiative),
                configured: data.configured.initiative,
              }
            : null,
          images: imageQuotaOverview(options.storage, scope, group, period.through),
        },
      };
    }
    if (query.field === 'initiative' && !group) return { ok: false, error: 'invalid_request' };
    const expected = query.expected;
    if (expected === undefined) return { ok: false, error: 'not_sent' };
    const { execution } = options;
    if (!execution) return { ok: false, error: 'not_sent' };
    const key = 'web-' + query.requestId;
    const row = store.claim(owner, { ...query, requestId: key });
    if (!row) return { ok: false, error: 'invalid_request' };
    const result =
      row.state !== 'working'
        ? ownerOutcome(row)
        : await execution.run(row, async () => {
            const result = await budget.update(
              ctx,
              { [query.field]: query.value },
              () => store.get(owner, key)?.state === 'working',
              () => {
                execution.finish(row, { ok: true, value: { state: 'done' } });
              },
              { [query.field]: expected },
            );
            if (!result.allowed && store.get(owner, key)?.state === 'working')
              execution.finish(row, {
                ok: false,
                error: result.code === 'conflict' ? 'stale_request' : 'forbidden',
              });
            return ownerOutcome(store.get(owner, key)!);
          });
    return result.ok
      ? { ok: true, value: { state: 'done' } }
      : { ok: false, error: result.error === 'forbidden' ? 'forbidden' : 'stale_request' };
  };
}
