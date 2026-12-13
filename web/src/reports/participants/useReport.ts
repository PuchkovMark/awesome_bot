import { useCallback, useEffect, useState } from 'react';

import { useLiveRead } from '../../shared/live/useLiveRead';
import { useLiveStamp } from '../../shared/live/LiveChanges';
import { CabinetError, type CabinetClient } from '../../shared/api';
import type { MemberReport, MemberQuery } from '../../../../src/contracts/cabinet-participants';

type ReportQuery = Extract<MemberQuery, { operation: 'members' }>;
export function useReport(
  client: CabinetClient,
  query: ReportQuery,
  denied: (message: string) => void,
  scope?: string,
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
    stamp === undefined ? undefined : stamp + '/' + revision,
    (background, signal) => {
      if (background && query.section === 'activity' && query.asOf !== undefined) {
        const latest = { ...query };
        delete latest.asOf;
        return client.detail<MemberReport>(latest, signal);
      }
      return client.detail<MemberReport>(query, signal);
    },
    scope,
  );
  const error = read?.error;
  useEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'stale_request', 'unauthorized', 'sign_in_required'].includes(error.reason)
    )
      denied(error.message);
  }, [error, denied]);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  return { data: read?.data ?? error?.message, previous: read?.previous, refresh };
}
