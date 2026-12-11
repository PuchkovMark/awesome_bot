const dayMs = 86_400_000;

export function metricsRetention(now: number) {
  const month = new Date(now);
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  month.setUTCMonth(month.getUTCMonth() - 11);
  return { day: Math.max(0, month.getTime()), hour: now - (now % dayMs) };
}
