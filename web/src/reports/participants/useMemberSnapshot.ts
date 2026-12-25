import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type {
  MemberCardData,
  MemberMetrics,
  MemberPermission,
  MemberSelection,
} from '../../../../src/contracts/cabinet-participants';
import { CabinetError, type CabinetClient } from '../../shared/api';
import { useLiveStamp } from '../../shared/live/LiveChanges';

type Snapshot = {
  data: MemberCardData;
  checked: string;
  guard: string;
  statistics: string;
  revision: number;
  changed: boolean;
  verifiedAt: number;
};

// Меняются счётчики доставленных работ, но набор миниатюр остаётся прежним.
function drawingTotals(gallery: MemberCardData['gallery'], { stats }: MemberMetrics) {
  let count = 0,
    edits = 0;
  for (const action of stats.actions) {
    if (action.outcome !== 'delivered') continue;
    if (action.operation === 'edit') edits += action.amount;
    if (action.operation === 'drawing') count += action.amount;
  }
  return { ...gallery, count: count + edits, edits };
}

function verified(
  previous: Snapshot,
  permission: MemberPermission,
  checked: string,
  guard: string,
): Snapshot {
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
    guard,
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
  const [shownRevision, markShown] = useState<number>();
  const [failure, fail] = useState<{
    error: CabinetError;
    background: boolean;
    retrying?: boolean;
  }>();
  const [hidden, hide] = useState(document.hidden);
  const [attempt, verify] = useState(0);
  const [rejected, reject] = useState<ReadonlySet<string>>(new Set());
  const focus = useRef<HTMLElement | null>(null);
  const area = useRef<HTMLDivElement>(null);
  // Общая отметка профилей меняется и от действий других людей. Закрываем
  // карточку сразу при возврате, истечении срока или отказе в доступе к файлу.
  const guard = [attempt, rejected.size].join('/');
  const blocked = hidden || (!!snapshot && snapshot.guard !== guard);
  const checking = !!snapshot && (blocked || snapshot.checked !== profile);
  // Сравниваем отметки при отрисовке. Событие могло прийти в том же обновлении,
  // что и ответ. До первой успешной сверки не монтируем даже миниатюры.
  const firstCheck = checking && snapshot.revision !== shownRevision;
  if (snapshot && !checking && snapshot.revision !== shownRevision) markShown(snapshot.revision);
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
  const metrics = periodChanged || snapshot?.statistics !== current;
  const drawings = periodChanged || data?.offset !== offset;
  const retry = () => fail((last) => last && { ...last, retrying: true });
  useEffect(() => {
    if (!failure?.background || failure.retrying || hidden) return;
    const timer = setTimeout(retry, 5000);
    return () => clearTimeout(timer);
  }, [failure, hidden]);

  // Запоминаем отметки на старте. Изменения того же типа не отменяют запрос:
  // после ответа сравним его отметки с последними и при необходимости дочитаем.
  const stamps = useEffectEvent(() => ({ checked: profile ?? '', statistics: current ?? '' }));
  const waiting = failure && !failure.retrying && !(failure.background && drawings);
  const active =
    !hidden && current !== undefined && (checking || (!waiting && (full || metrics || drawings)));
  const readMetrics = !full && !checking && metrics;
  const readDrawings = !full && !checking && drawings;
  useEffect(() => {
    if (!active) return;
    const { checked, statistics } = stamps();
    const controller = new AbortController();
    const signal = controller.signal;
    const target = { chatId, generation, user, view, period, offset };
    async function read(): Promise<Snapshot> {
      if (snapshot && checking) {
        const { period, offset } = snapshot.data;
        const permission = await client.detail(
          { ...target, period, offset, operation: 'member_check' },
          signal,
        );
        if (signal.aborted) return snapshot;
        // После возврата нельзя показать данные между двумя проверками прав.
        const confirmed = checked === stamps().checked ? guard : snapshot.guard;
        return verified(snapshot, permission, checked, confirmed);
      }
      if (!snapshot || full) {
        const card = await client.detail({ ...target, operation: 'member_card' }, signal);
        return {
          data: card,
          changed: false,
          checked,
          guard,
          statistics,
          revision,
          verifiedAt: card.through,
        };
      }
      const old = snapshot.data;
      const [values, page] = await Promise.all([
        readMetrics ? client.detail({ ...target, operation: 'member_stats' }, signal) : undefined,
        readDrawings
          ? client.detail({ ...target, operation: 'member_gallery' }, signal)
          : undefined,
      ]);
      const activity = values ? { ...values.activity, name: old.activity.name } : old.activity;
      return {
        ...snapshot,
        statistics: values ? statistics : snapshot.statistics,
        verifiedAt: page?.through ?? snapshot.verifiedAt,
        data: {
          ...old,
          ...values,
          ...page,
          activity,
          role: old.role,
          profile: old.profile,
          gallery: page?.gallery ?? (values ? drawingTotals(old.gallery, values) : old.gallery),
        },
      };
    }
    void read()
      .then((value) => {
        if (signal.aborted) return;
        set(value);
        if (!checking) fail(undefined);
      })
      .catch((reason: unknown) => {
        if (signal.aborted) return;
        const error =
          reason instanceof CabinetError
            ? reason
            : new CabinetError('unavailable', 'Нет связи с Пеньком.');
        const denied = ['forbidden', 'stale_request', 'sign_in_required'].includes(error.reason);
        if (checking || denied) set(undefined);
        fail({ error, background: !denied && readMetrics && !readDrawings });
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
    guard,
    snapshot,
    active,
    checking,
    revision,
    full,
    readMetrics,
    readDrawings,
  ]);
  return {
    data: firstCheck ? undefined : data,
    error: failure?.error,
    blocked: blocked || firstCheck,
    area,
    refresh,
    retry: failure?.background ? retry : refresh,
    changed: snapshot?.changed,
    pending: full || drawings,
    rejected,
    reject: (key: string) => reject((previous) => new Set(previous).add(key)),
  };
}
