import type { UserId } from '../contracts/index';
import type { CabinetTarget } from '../contracts/cabinet-bot';
import type { Storage } from '../storage/types';
import { activeCabinetChat, localChat } from '../storage/cabinet-participants';

export function memberAccess(
  storage: Storage,
  actor: UserId,
  target: CabinetTarget & { view: 'local' | 'owner' },
  installationOwner: boolean,
) {
  return target.view === 'owner'
    ? installationOwner && activeCabinetChat(storage, target)
    : Boolean(localChat(storage, actor, target));
}
