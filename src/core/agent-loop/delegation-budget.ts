/** В принятых просьбах считаем шаги только для диагностики. Реальный допуск
 * защищает остаток для финала при каждом резервировании в общей очереди. */
export function delegationBudget(baseSteps: number, expanded: boolean, unlimited = false) {
  const accepted = new Map<number, number>();
  const finished = new Set<number>();
  const allowance = expanded ? 5 : 0;
  const limit = () => (unlimited ? Infinity : baseSteps + accepted.size * allowance);
  const used = () => Array.from(accepted.values()).reduce((sum, n) => sum + n, 0);
  function available(branch: number, parents: number) {
    if (finished.has(branch) || (!accepted.has(branch) && accepted.size >= 2)) return false;
    if (unlimited) return true;
    let held = 1;
    for (const [other, count] of accepted)
      if (other !== branch && !finished.has(other)) held += Math.max(0, allowance - count);
    return parents + used() + held < limit() + (accepted.has(branch) ? 0 : allowance);
  }
  return {
    available,
    used,
    limit,
    sent(branch: number, step: number) {
      const count = accepted.get(branch) ?? 0;
      if (step !== count || finished.has(branch) || (!count && accepted.size >= 2)) return false;
      accepted.set(branch, count + 1);
      return true;
    },
    finish(branch: number) {
      finished.add(branch);
      return accepted.has(branch);
    },
  };
}
