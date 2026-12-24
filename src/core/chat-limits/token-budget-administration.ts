import type { AuthorizationContext, ChatId, UserId } from '../../contracts/index';
import type { Storage } from '../../storage/index';
import { tokenBudgetStore, type TokenBudgetPatch } from '../../storage/token-budget-store';
import { deny, type createAuthorizationService } from '../authorization/service';

export function createTokenBudgetAdministration(options: {
  readonly storage: Storage;
  readonly authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  readonly isGroupChat: (chatId: ChatId) => boolean;
  readonly now?: () => number;
}) {
  const store = tokenBudgetStore(options.storage);
  const time = options.now ?? Date.now;

  return Object.freeze({
    async read(context: AuthorizationContext) {
      const decision = await options.authorization.check(context, 'usage.read');
      if (!decision.allowed) return decision;
      return {
        allowed: true,
        ...store.readConfigured(context.scope, options.isGroupChat(context.chatId), time()),
      } as const;
    },
    async update(
      context: AuthorizationContext,
      patch: TokenBudgetPatch,
      isCurrent: () => boolean,
      committed?: () => void,
      expected?: TokenBudgetPatch,
    ) {
      const snapshot = { ...patch };
      const base = expected && { ...expected };
      const decision = await options.authorization.check(context, 'usage.configure');
      if (!decision.allowed) return decision;
      if (!isCurrent()) return deny('conflict');
      const group = options.isGroupChat(context.chatId);
      const value = base
        ? store.updateIfCurrent(context.scope, group, snapshot, time(), base, committed)
        : store.update(context.scope, group, snapshot, time(), committed);
      return value ? ({ allowed: true, value } as const) : deny('conflict');
    },
    /** Вход только из доверенного пути личных команд владельца. */
    overview(sender: UserId) {
      const decision = options.authorization.checkInstallationOwner(sender, 'usage.read');
      if (!decision.allowed) return decision;
      return { allowed: true, value: store.overview(options.isGroupChat, time()) } as const;
    },
  });
}
