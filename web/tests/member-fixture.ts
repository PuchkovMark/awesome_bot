import type { MemberCardData, MemberMetrics } from '../../src/contracts/cabinet-participants';
export function testMemberMetrics(): MemberMetrics {
  const through = Date.UTC(2026, 11, 23, 15);
  const from = Date.UTC(2026, 0, 1);
  const total = { count: 312, coverage: 'complete' } as const;
  const user = 'vk:184';
  return {
    chatId: 'vk:2000000008',
    generation: 1,
    user,
    period: 'year',
    view: 'owner',
    role: 'member',
    from,
    through,
    offset: 0,
    activity: {
      name: 'Лена Орлова',
      user,
      messages: 312,
      requests: 26,
      lastMessage: through,
      model: null,
      generator: null,
    },
    coverage: { messages: 'complete', requests: 'complete', tokens: 'none', movements: 'complete' },
    starts: { messages: from, requests: from, tokens: from, movements: from },
    stats: {
      timeline: {
        points: [{ ...total, at: from }],
        weekdays: Array.from({ length: 7 }, () => total),
        total,
      },
      startedAt: from,
      lastMessage: through,
      movements: [],
      changes: 0,
      tokens: [],
      actions: [{ operation: 'reminder', outcome: 'created', amount: 1 }],
      orderKinds: { image: 13, web: 1, both: 0 },
    },
  };
}

export function testMember(): MemberCardData {
  const metrics = testMemberMetrics();
  const { through } = metrics;
  return {
    ...metrics,
    profileVersion: 'a'.repeat(43),
    profile: {
      status: 'filled',
      pairs: [{ question: 'Куда любишь ездить?', answer: 'К озеру' }],
      picture: '0123456789abcdef',
      restricted: false,
    },
    gallery: {
      count: 12,
      edits: 1,
      partial: false,
      available: 2,
      next: null,
      items: [1, 2].map((id) => ({
        id,
        created: through - id,
        expires: through + 1000000,
        kind: 'drawing',
      })),
    },
  };
}
