import { useCallback, useLayoutEffect, useEffectEvent, useState } from 'react';

import { useLiveRead } from '../../shared/live/useLiveRead';
import { useLiveStamp } from '../../shared/live/LiveChanges';
import { CabinetError, type CabinetClient } from '../../shared/api';
import type { MemberQuery } from '../../../../src/contracts/cabinet-participants';

type ReportQuery = Extract<MemberQuery, { operation: 'members' }>;
export function useReport(
  client: CabinetClient,
  query: ReportQuery,
  denied: (error: CabinetError) => void,
  visible = true,
) {
  const [revision, setRevision] = useState(0);
  const stamp = useLiveStamp(
    query.section === 'messages'
      ? 'messages'
      : query.section === 'movements'
        ? 'movements'
        : 'participants',
  );
  const read = useLiveRead(
    query,
    !visible || stamp === undefined ? undefined : stamp + '/' + revision,
    async (background, signal) => {
      if (query.section !== 'activity') return client.detail(query, signal);
      const latest = { ...query };
      if (background) delete latest.asOf;
      try {
        return await client.detail(latest, signal);
      } catch (error) {
        if (
          !latest.directory ||
          !(error instanceof CabinetError) ||
          error.reason !== 'invalid_request'
        )
          throw error;
        delete latest.directory;
        return client.detail(latest, signal);
      }
    },
    [query.view, query.chatId, query.generation, query.section].join('/'),
  );
  const error = read?.error;
  const close = useEffectEvent(denied);
  useLayoutEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'stale_request', 'unauthorized', 'sign_in_required'].includes(error.reason)
    )
      close(error);
  }, [error]);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  return {
    data: read?.data,
    previous: read?.previous,
    error,
    refresh,
    refreshing: read?.refreshing,
  };
}
