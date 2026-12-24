import type { MemberReport } from '../../../../src/contracts/cabinet-participants';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { CabinetClient, CabinetError } from '../../shared/api';
import type { CoverageSource } from '../../shared/ui/CoverageNotice';
export const dateTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
export const fmt = (at: number) => dateTime.format(at) + ' UTC';

export function MessageCheckNotice({ report }: { report: MemberReport }) {
  const checks = report.messageChecks;
  if (!checks) return null;
  const { confirmed, pending, unavailable, excluded, expired } = checks;
  if (!pending && !unavailable && !excluded && !expired) return null;
  const parts = [
    confirmed === null
      ? 'Пока нет подтверждённого итога'
      : 'Подтверждено ' + confirmed.toLocaleString('ru-RU'),
    pending > 0 && 'ждут сверки с VK ' + pending.toLocaleString('ru-RU'),
    unavailable > 0 && 'VK не вернул ' + unavailable.toLocaleString('ru-RU'),
    excluded > 0 && 'исключено после проверки ' + excluded.toLocaleString('ru-RU'),
  ];
  return (
    <p className="member-note" role="status">
      {parts.filter(Boolean).join(', ')}.
      {expired && ' Для части периода истёк срок хранения сообщений.'}
    </p>
  );
}

export type ReportProps = {
  client: CabinetClient;
  onDenied?: (error: CabinetError) => void;
  chat: CabinetTarget & { title?: string | null };
  view: 'local' | 'owner';
};
export type SectionProps = ReportProps & { denied: (error: CabinetError) => void };
const sourceNames = {
  messages: 'сообщений',
  requests: 'обращений к боту',
  tokens: 'расхода токенов',
  movements: 'изменений состава',
} as const;
export function memberSources(
  report: MemberReport | undefined,
  keys: (keyof typeof sourceNames)[],
): CoverageSource[] {
  if (!report) return [];
  return keys.map((key) => ({
    name: sourceNames[key],
    from: report.from,
    through: report.through,
    coverage:
      key === 'messages'
        ? (report.messageTimeline?.total.coverage ?? report.coverage.messages)
        : report.coverage[key],
    // Отдельные восстановленные записи могут предшествовать непрерывному учёту.
    start:
      report.starts[key] === null ? null : Math.max(report.starts.movements, report.starts[key]),
  }));
}
