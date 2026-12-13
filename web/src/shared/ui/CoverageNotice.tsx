import Alert from '@mui/material/Alert';
import type { Coverage } from '../../../../src/contracts/cabinet-participants';
import type { TokenAmounts } from '../../../../src/contracts/cabinet-reports';

export interface CoverageSource {
  name: string;
  from: number;
  through: number;
  start: number | null;
  coverage?: Coverage;
}

export function missingTokenMeasurement(amount: TokenAmounts | null | undefined) {
  return !!amount && (amount.unknownInput !== '0' || amount.unknownOutput !== '0');
}

const names = new Intl.ListFormat('ru', { type: 'conjunction' });
const explanations = {
  late: (what: string) => 'За начало периода нет непрерывной истории ' + what + '.',
  before: (what: string) => 'Выбранный период предшествует непрерывному учёту ' + what + '.',
  gap: (what: string) => 'В истории ' + what + ' есть интервалы без наблюдений.',
  absent: (what: string) => 'За выбранный период нет записей для подсчёта ' + what + '.',
};
type Limitation = keyof typeof explanations;

function limitation({ from, through, start, coverage }: CoverageSource): Limitation | undefined {
  if (coverage === 'complete') return;
  if (start !== null && start > through) return 'before';
  if (coverage === 'none') return 'absent';
  if (start !== null && start > from) return 'late';
  if (coverage === 'partial') return 'gap';
  if (start === null) return 'absent';
}

export function CoverageNotice({
  sources = [],
  missingTokens = false,
}: {
  sources?: CoverageSource[];
  missingTokens?: boolean;
}) {
  const byName = new Map<string, Limitation>();
  for (const source of sources) {
    const reason = limitation(source);
    if (!reason) continue;
    const previous = byName.get(source.name);
    // График и таблица могут охватывать разные периоды одного показателя.
    byName.set(source.name, previous && previous !== reason ? 'gap' : reason);
  }
  const reasons: string[] = [];
  for (const [reason, explain] of Object.entries(explanations)) {
    const affected = [...byName].filter(([, limit]) => limit === reason).map(([name]) => name);
    if (affected.length) reasons.push(explain(names.format(affected)));
  }
  if (missingTokens)
    reasons.push('Для части запросов не записан расход входных или выходных токенов.');
  if (!reasons.length) return null;
  return (
    <Alert
      severity="warning"
      variant="outlined"
      role="status"
      aria-label="Ограничения статистики"
      className="coverage-notice"
    >
      <strong>Часть статистики недоступна.</strong> {reasons.join(' ')}
    </Alert>
  );
}
