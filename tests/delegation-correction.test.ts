import { expect, test } from 'vitest';
import { call, calls, helperFixture, task } from './helpers/delegation-fixture';

const calculate = (id: string) => call('calculate', id, { value: id });

test.each([
  ['quota', 'limit', 1],
  ['revoked', 'cancelled', 1],
  ['denied', 'unavailable', 1],
  ['change_tool', 'incomplete', 2],
  ['multiple', 'incomplete', 2],
  ['wrong_after_success', 'incomplete', 3],
] as const)(
  'один ход для расчёта на всю ветвь, ограничение %s',
  async (scenario, status, attempts) => {
    let budget = 1;
    let visible = true;
    const f = helperFixture({
      allowedTools: () => [
        {
          name: 'calculate',
          access: 'read',
          description: 'Сверка',
          parameters: { type: 'object' },
        },
      ],
      unlimited: true,
      takeHelperStep: () => scenario !== 'quota' || budget-- > 0,
      visible: () => visible,
    });
    f.attempt.mockResolvedValueOnce(
      calls(calculate('a'), ...(scenario === 'multiple' ? [calculate('b')] : [])),
    );
    f.tool.mockImplementation(async (c) => {
      if (scenario === 'denied') return;
      if (scenario === 'revoked') visible = false;
      if (scenario === 'wrong_after_success' && c.id === 'c')
        return { ref: 'read:c', text: '200 ₽', messageIds: [7] };
      return 'unverified_values';
    });
    f.attempt
      .mockResolvedValueOnce(
        calls(scenario === 'change_tool' ? call('history_search', 'k', {}) : calculate('c')),
      )
      .mockResolvedValueOnce(calls(calculate('d')));
    const report = await f.execute(task('total', ['calculate']));
    expect(report.status).toBe(status);
    if (status === 'incomplete') expect(report.incompleteReason).toBe('unverified_values');
    expect(report.citations).toEqual([]);
    expect(f.attempt).toHaveBeenCalledTimes(attempts);
    if (scenario === 'change_tool') expect(f.tool).toHaveBeenCalledOnce();
  },
);
