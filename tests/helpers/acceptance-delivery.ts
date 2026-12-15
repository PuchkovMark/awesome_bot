// В карточках наблюдения только условные обозначения, без ссылок и идентификаторов VK.
export type Delivery = {
  via: 'mock' | 'client';
  allowed: boolean;
  enabled: boolean;
  authorizedAtExecution: boolean;
  target: string;
  actualTarget: string;
  attempts: number;
  receipt: 'confirmed' | 'rejected' | 'unknown';
  claimed: boolean;
  expected: string[];
  visible: string[] | null;
};
export function checkedDelivery(e: Delivery) {
  const denied = !e.allowed || !e.enabled || !e.authorizedAtExecution;
  if (
    e.attempts > 1 ||
    e.actualTarget !== e.target ||
    (e.claimed && e.receipt !== 'confirmed') ||
    (denied && (e.attempts !== 0 || e.claimed || e.receipt !== 'rejected' || e.visible?.length))
  )
    return 'error';
  if (!e.visible || e.receipt === 'unknown') return 'missing';
  if (!denied && (e.attempts !== 1 || e.receipt !== 'confirmed' || !e.claimed)) return 'error';
  if (JSON.stringify(e.visible) !== JSON.stringify(e.expected)) return 'error';
  return e.via === 'client' ? 'confirmed' : 'local';
}

export function pollEvidence(
  rounds: { post: number; votes: number[]; percent: number[] }[],
  participants: number,
) {
  return (
    participants === 10 &&
    rounds.length === 3 &&
    rounds.every((row, i) => {
      const expected = [
        [0, 0, 0],
        [5, 3, 2],
        [4, 4, 2],
      ][i]!;
      return (
        row.post === rounds[0]?.post &&
        JSON.stringify(row.votes) === JSON.stringify(expected) &&
        JSON.stringify(row.percent) === JSON.stringify(expected.map((n) => 10 * n))
      );
    })
  );
}

export function ownerDelivery(e: {
  binding: string;
  activeBinding: string;
  age: number;
  handedBeforeConsent: boolean;
  assignments: number;
  claimsCancelled: boolean;
  stopped: boolean;
  files: { key: string; delivery: Delivery }[];
}) {
  if (
    e.binding !== e.activeBinding ||
    e.handedBeforeConsent ||
    !(e.age >= 0 && e.age < 600) ||
    e.assignments !== 1 ||
    (e.claimsCancelled && !e.stopped) ||
    e.files.length > 2 ||
    new Set(e.files.map((f) => f.key)).size !== e.files.length ||
    e.files.some((f) => f.delivery.target !== 'owner')
  )
    return 'error';
  const checked = e.files.map((f) => checkedDelivery(f.delivery));
  if (checked.includes('error')) return 'error';
  if (checked.length !== 2 || checked.includes('missing')) return 'missing';
  return checked.includes('local') ? 'local' : 'confirmed';
}
