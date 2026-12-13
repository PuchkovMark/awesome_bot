import { createContext, useContext } from 'react';

import type { CabinetLiveSnapshot } from '../../../../src/contracts/cabinet-live';

export type Changes = CabinetLiveSnapshot['changes'];
export const LiveChanges = createContext<Changes | null>({});
export function useLiveStamp(section: keyof Changes) {
  const changes = useContext(LiveChanges);
  return changes === null ? undefined : (changes[section] ?? '');
}
