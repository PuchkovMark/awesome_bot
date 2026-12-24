import type { MemberRead, MemberUpdate } from './cabinet-participants';
function row(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function count(v: unknown) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}
function instant(value: unknown): value is number {
  return typeof value === 'number' && count(value) && value <= 8640000000000000;
}
function coverage(value: unknown) {
  return value === 'complete' || value === 'none' || value === 'partial';
}
function amount(value: unknown) {
  return (
    row(value) &&
    ['input', 'output', 'attempts', 'unknownInput', 'unknownOutput'].every((key) => {
      const field = value[key];
      return typeof field === 'string' && /^\d{1,20}$/.test(field);
    })
  );
}
function messages(value: unknown) {
  return row(value) && coverage(value.coverage) && (value.count === null || count(value.count));
}
function statistics(stats: unknown) {
  if (!row(stats) || !row(stats.timeline) || !row(stats.orderKinds)) return false;
  const { timeline, orderKinds } = stats;
  return (
    (stats.lastMessage === null || instant(stats.lastMessage)) &&
    instant(stats.startedAt) &&
    count(stats.changes) &&
    messages(timeline.total) &&
    Array.isArray(timeline.points) &&
    timeline.points.length <= 31 &&
    timeline.points.every((p) => row(p) && instant(p.at) && messages(p)) &&
    Array.isArray(timeline.weekdays) &&
    timeline.weekdays.length === 7 &&
    timeline.weekdays.every(messages) &&
    Array.isArray(stats.movements) &&
    stats.movements.every(
      (m) =>
        row(m) &&
        ['joined', 'left', 'removed', 'absent'].includes(String(m.change)) &&
        instant(m.earliest) &&
        instant(m.latest) &&
        (m.exact === 0 || m.exact === 1),
    ) &&
    Array.isArray(stats.actions) &&
    stats.actions.every(
      (a) =>
        row(a) &&
        typeof a.operation === 'string' &&
        typeof a.outcome === 'string' &&
        count(a.amount),
    ) &&
    Array.isArray(stats.tokens) &&
    stats.tokens.every(
      (t) =>
        row(t) &&
        amount(t) &&
        count(t.errors) &&
        count(t.retries) &&
        count(t.media) &&
        typeof t.purpose === 'string',
    ) &&
    count(orderKinds.image) &&
    count(orderKinds.web) &&
    count(orderKinds.both)
  );
}
export function validMemberResponse(q: MemberRead | MemberUpdate, v: unknown) {
  if (
    !row(v) ||
    q.chatId !== v.chatId ||
    q.user !== v.user ||
    q.generation !== v.generation ||
    q.period !== v.period ||
    q.view !== v.view
  )
    return false;
  if (q.operation === 'member_image')
    return (
      q.key === v.key &&
      q.preview === v.preview &&
      (v.mediaType === 'image/jpeg' || v.mediaType === 'image/png') &&
      typeof v.base64 === 'string' &&
      v.base64.length > 0 &&
      v.base64.length <= (q.preview ? 350000 : 2796204) &&
      /^[a-zA-Z0-9+/]+={0,2}$/.test(v.base64)
    );
  const { profile, stats, gallery, activity } = v;
  if (q.offset !== v.offset || !instant(v.from) || !instant(v.through) || v.through < v.from)
    return false;
  const version =
    typeof v.profileVersion === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(v.profileVersion);
  if (q.operation === 'member_check')
    return (
      version &&
      Object.keys(v).length === 11 &&
      ['filled', 'empty', 'unknown'].includes(String(v.status)) &&
      Array.isArray(v.drawings) &&
      v.drawings.length <= 12 &&
      v.drawings.every(count)
    );
  const drawings =
    row(gallery) &&
    typeof gallery.partial === 'boolean' &&
    count(gallery.count) &&
    count(gallery.edits) &&
    Array.isArray(gallery.items) &&
    gallery.items.length <= 12 &&
    (gallery.available === null ? !gallery.items.length : count(gallery.available)) &&
    (gallery.next === null || gallery.next === q.offset + 12) &&
    gallery.items.every(
      (i) =>
        row(i) &&
        count(i.id) &&
        instant(i.created) &&
        instant(i.expires) &&
        i.created < i.expires &&
        (i.kind === 'drawing' || i.kind === 'edit'),
    );
  if (q.operation === 'member_gallery') return drawings && Object.keys(v).length === 9;
  const metrics =
    (v.role === 'admin' || v.role === 'member' || v.role === 'unknown') &&
    row(v.coverage) &&
    coverage(v.coverage.messages) &&
    coverage(v.coverage.movements) &&
    coverage(v.coverage.tokens) &&
    coverage(v.coverage.requests) &&
    row(v.starts) &&
    row(activity) &&
    activity.user === q.user &&
    (activity.name === null || typeof activity.name === 'string') &&
    (activity.messages === null || count(activity.messages)) &&
    (activity.requests === null || count(activity.requests)) &&
    (activity.model === null || amount(activity.model)) &&
    (activity.generator === null || amount(activity.generator)) &&
    statistics(stats);
  if (q.operation === 'member_stats') return metrics && Object.keys(v).length === 13;
  return (
    metrics &&
    drawings &&
    (v.profileVersion === undefined || version) &&
    row(profile) &&
    ['filled', 'empty', 'unknown'].includes(String(profile.status)) &&
    typeof profile.restricted === 'boolean' &&
    (profile.picture === null ||
      (typeof profile.picture === 'string' && /^[a-f0-9]{16}$/.test(profile.picture))) &&
    Array.isArray(profile.pairs) &&
    profile.pairs.every(
      (p) => row(p) && typeof p.question === 'string' && typeof p.answer === 'string',
    ) &&
    ((profile.status === 'filled' && !profile.restricted) ||
      (!profile.pairs.length && profile.picture === null))
  );
}
