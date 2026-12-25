import type { CabinetQuery } from '../../src/contracts/cabinet-bot';
import type { MemberReport, MemberActivity } from '../../src/contracts/cabinet-participants';
import { metricsWindow } from '../../src/core/chat-request-metrics';
import { refreshKeys } from '../../src/contracts/cabinet-refresh';
import { testMember } from './member-fixture';

export const group = {
  chatId: 'vk:2000000008',
  generation: 1,
  title: 'Озёрный клуб',
  role: 'admin',
} as const;
export const snapshot = Date.UTC(2026, 11, 23, 10, 30);
export function directory(
  q: Extract<CabinetQuery, { operation: 'members' }>,
  updated = false,
): MemberReport {
  const range = metricsWindow(q.period, snapshot);
  const { from } = range;
  const page = q.section === 'activity' ? q : null;
  const people: MemberActivity[] = Array.from({ length: 120 }, (_, i) => ({
    user: `vk:${1000 + i}`,
    name: i === 0 || i === 3 ? 'Анна Орлова' : 'Участник ' + (i + 1),
    messages: 120 - i,
    requests: 0,
    lastMessage: from,
    model: null,
    generator: null,
    form:
      i === 119 ? 'unknown' : (i === 0 && !updated) || (i >= 75 && i <= 118) ? 'empty' : 'filled',
  }));
  const filter = page?.directory;
  const filtered = people.filter(
    (person) =>
      (!filter || filter.form === 'all' || person.form === filter.form) &&
      (!filter?.search || [person.name, person.user].some((v) => v?.includes(filter.search))),
  );
  if (page?.direction === 'asc') filtered.reverse();
  const total = { count: 312, coverage: 'complete' } as const;
  return {
    ...range,
    people: 120,
    rosterComplete: true,
    snapshotAt: snapshot,
    coverage: {
      messages: 'complete',
      requests: 'complete',
      movements: 'complete',
      tokens: 'complete',
    },
    starts: { messages: from, requests: from, tokens: from, movements: from },
    total: null,
    intervals: [],
    next: null,
    members: page ? filtered.slice(page.offset, page.offset + page.limit) : [],
    totalMembers: filtered.length,
    forms: { all: 120, filled: updated ? 75 : 74, empty: updated ? 44 : 45, unknown: 1 },
    messageTimeline: {
      total,
      points: range.points.map((at, i) => ({ ...total, at, count: i + 1 })),
      weekdays: Array.from({ length: 7 }, () => total),
    },
    points: range.points.map((at) => ({ at, coverage: 'complete', joined: 1, departed: 0 })),
  };
}
export function overviewReply(q: CabinetQuery, updated = false) {
  if (q.operation === 'watch') {
    const keys = q.topic ? refreshKeys(q.topic) : ['settings'];
    return {
      topic: q.topic,
      ...(q.guard && { guard: 'g'.repeat(43) }),
      cursor: 'a'.repeat(43),
      changes: Object.fromEntries(keys.map((k) => [k, 'a'.repeat(43)])),
    };
  }
  if (q.operation === 'member_chats') return { chats: [group], next: null };
  if (q.operation === 'members') return directory(q, updated);
  if (q.operation === 'member_card') {
    const data = testMember();
    const empty = q.user === 'vk:1000' && !updated;
    return {
      ...data,
      period: q.period,
      user: q.user,
      view: q.view,
      activity: { ...data.activity, user: q.user, name: 'Анна Орлова' },
      profile: empty
        ? { status: 'empty', pairs: [], picture: null, restricted: false }
        : data.profile,
    };
  }
  if (q.operation === 'local_report') {
    const range = metricsWindow(q.period, snapshot);
    const model = { steps: '0', attempts: '0', errors: '0', tools: '0' };
    const amounts = {
      attempts: '0',
      input: '0',
      output: '0',
      unknownInput: '0',
      unknownOutput: '0',
    };
    const total = {
      requests: '24',
      delivered: '23',
      quota: '1',
      images: '0',
      web: '0',
      queueFull: '0',
      flood: '0',
      expired: '0',
      interrupted: '0',
      waitingMs: 0,
      waitingCount: '24',
      processingMs: 2100,
      processingCount: '23',
      partial: '0',
      unknown: '0',
      failed: '0',
      started: '0',
      finished: '0',
      main: model,
      subagents: model,
    };
    if (q.section === 'tokens')
      return {
        section: 'tokens',
        report: {
          ...range,
          points: [],
          startedAt: 0,
          total: null,
          split: { startedAt: 0, image: amounts, web: amounts, both: amounts, generator: amounts },
        },
      };
    return {
      section: q.section,
      report: {
        ...range,
        startedAt: 0,
        requestsStartedAt: 0,
        operationsStartedAt: 0,
        operations: [],
        total,
        points: range.points.map((at, i) => ({
          at,
          requests: '2',
          images: '0',
          web: '0',
          waiting: '0',
          processing: '2100',
          errors: '0',
          quota: i === 1 ? '1' : '0',
          partial: '0',
          unknown: '0',
        })),
      },
    };
  }
  throw Error('Неожиданная операция ' + q.operation);
}
