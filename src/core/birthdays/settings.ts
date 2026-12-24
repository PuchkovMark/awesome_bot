import { localMinute } from '../chat-control/local-minute';

export function parseBirthdayControl(raw: string) {
  const match = /^\/поздравления(?:\s+(.+))?$/iu.exec(raw.trim());
  if (!match) return;
  const argument = match[1]?.toLowerCase();
  if (!argument) return { kind: 'read' } as const;
  if (['вкл', 'выкл', 'включить', 'выключить'].includes(argument))
    return { kind: 'edit', edit: { enabled: argument.startsWith('вкл') } } as const;
  const time = /^время\s+(.+)$/u.exec(argument);
  const minute = time && localMinute(time[1]!);
  if (typeof minute === 'number') return { kind: 'edit', edit: { minute } } as const;
  return { kind: 'help' } as const;
}
export function describeSchedule(
  state: { minute: number; enabledAt: number | null },
  timezone: string,
) {
  const time = [Math.floor(state.minute / 60), state.minute % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  return (
    'Поздравлять с днём рождения — ' +
    (state.enabledAt === null ? 'выключено' : 'включено') +
    ', ' +
    time +
    ' (' +
    timezone +
    ').'
  );
}
