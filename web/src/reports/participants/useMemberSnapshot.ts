import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  MemberCardData,
  MemberPermission,
  MemberSelection,
} from '../../../../src/contracts/cabinet-participants';
import { CabinetError, type CabinetClient } from '../../shared/api';
import { useLiveStamp } from '../../shared/live/LiveChanges';

type Snapshot = {
  data: MemberCardData;
  checked: string;
  statistics: string;
  revision: number;
  changed: boolean;
  verifiedAt: number;
};
function verified(previous: Snapshot, permission: MemberPermission, checked: string): Snapshot {
  const { data } = previous;
  const changed = !data.profileVersion || permission.profileVersion !== data.profileVersion;
  const profile = changed
    ? { status: permission.status, picture: null, pairs: [], restricted: false }
    : data.profile;
  const gallery = {
    ...data.gallery,
    items: data.gallery.items.filter(
      (item) => permission.drawings.includes(item.id) && item.expires > permission.through,
    ),
  };
  return {
    ...previous,
    checked,
    changed: previous.changed || changed,
    verifiedAt: permission.through,
    data: { ...data, profile, gallery },
  };
}

export function useMemberSnapshot(
  client: CabinetClient,
  selection: MemberSelection & { offset: number },
) {
  const { chatId, generation, view, user, period, offset } = selection;
  const current = useLiveStamp('participants');
  const profile = useLiveStamp('profile');
  const [snapshot, set] = useState<Snapshot>();
  const [revision, reload] = useState(0);
  const [error, fail] = useState<CabinetError>();
  const [hidden, hide] = useState(document.hidden);
  const [attempt, verify] = useState(0);
  const [rejected, reject] = useState<ReadonlySet<string>>(new Set());
  const focus = useRef<HTMLElement | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const checked = [profile, attempt, rejected.size].join('/');
  const blocked = hidden || (!!snapshot && snapshot.checked !== checked);
  const data = snapshot?.data;
  const expired = Math.min(...(data?.gallery.items.map((item) => item.expires) ?? []));
  useEffect(() => {
    if (!snapshot || !Number.isFinite(expired) || blocked) return;
    const timer = setTimeout(
      () => verify((n) => n + 1),
      Math.min(2147483647, Math.max(100, expired - snapshot.verifiedAt)),
    );
    return () => clearTimeout(timer);
  }, [snapshot?.verifiedAt, expired, blocked]);
  useLayoutEffect(() => {
    let paused = document.hidden;
    const pause = () => {
      if (paused) return;
      paused = true;
      const element = document.activeElement;
      if (element instanceof HTMLElement && area.current?.contains(element))
        focus.current = element;
      hide(true);
      verify((n) => n + 1);
    };
    const resume = () => {
      if (document.hidden) return pause();
      if (!paused) return;
      paused = false;
      hide(false);
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', resume);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', resume);
    };
  }, []);
  useLayoutEffect(() => {
    if (blocked || !focus.current) return;
    if (document.activeElement === document.body) focus.current.focus({ preventScroll: true });
    focus.current = null;
  }, [blocked]);

  const refresh = () => {
    fail(undefined);
    reload((n) => n + 1);
  };
  const full = revision !== snapshot?.revision;
  const periodChanged = data?.period !== period;
  // Новая статистика дождётся проверки доступа, даже если в беседе непрерывно пишут.
  const statistics = blocked && snapshot && !full ? snapshot.statistics : current;
  const metrics = periodChanged || snapshot?.statistics !== statistics;
  const drawings = periodChanged || data?.offset !== offset;
  useEffect(() => {
    if (hidden || statistics === undefined || error || (!full && !blocked && !metrics && !drawings))
      return;
    const controller = new AbortController();
    const signal = controller.signal;
    const target = { chatId, generation, user, view, period, offset };
    async function read(stamp: string): Promise<Snapshot> {
      if (!snapshot || full) {
        const card = await client.detail({ ...target, operation: 'member_card' }, signal);
        return {
          data: card,
          changed: false,
          checked,
          statistics: stamp,
          revision,
          verifiedAt: card.through,
        };
      }
      const old = snapshot.data;
      if (blocked) {
        const permission = await client.detail(
          { ...target, period: old.period, offset: old.offset, operation: 'member_check' },
          signal,
        );
        return verified(snapshot, permission, checked);
      }
      const [values, page] = await Promise.all([
        metrics ? client.detail({ ...target, operation: 'member_stats' }, signal) : undefined,
        drawings ? client.detail({ ...target, operation: 'member_gallery' }, signal) : undefined,
      ]);
      const activity = values
        ? { ...values.activity, name: values.activity.name ?? old.activity.name }
        : old.activity;
      return {
        ...snapshot,
        statistics: stamp,
        verifiedAt: page?.through ?? snapshot.verifiedAt,
        data: {
          ...old,
          ...values,
          ...page,
          activity,
          profile: old.profile,
          gallery: page?.gallery ?? old.gallery,
        },
      };
    }
    void read(statistics)
      .then((value) => {
        if (!signal.aborted) set(value);
      })
      .catch((reason: unknown) => {
        if (signal.aborted) return;
        const failure =
          reason instanceof CabinetError
            ? reason
            : new CabinetError('unavailable', 'Нет связи с Пеньком.');
        if (['forbidden', 'stale_request', 'sign_in_required'].includes(failure.reason))
          set(undefined);
        fail(failure);
      });
    return () => controller.abort();
  }, [
    client,
    chatId,
    generation,
    view,
    user,
    period,
    offset,
    statistics,
    checked,
    snapshot,
    hidden,
    blocked,
    revision,
    full,
    metrics,
    drawings,
    error,
  ]);
  return {
    data,
    error,
    blocked,
    area,
    refresh,
    changed: snapshot?.changed,
    pending: full || metrics || drawings,
    rejected,
    reject: (key: string) => reject((previous) => new Set(previous).add(key)),
  };
}
