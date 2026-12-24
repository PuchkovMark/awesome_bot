import { Alert, Button } from '@mui/material';
export { RefreshButton as RefreshReport } from '../shared/ui/RefreshButton';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import SvgIcon from '@mui/material/SvgIcon';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import { useId, type ReactNode } from 'react';
import { cabinetPeriods, type CabinetPeriod } from '../../../src/contracts/cabinet-reports';

const periods = { today: 'День', week: 'Неделя', month: 'Месяц', year: 'Год' };

export function PeriodButtons({
  period,
  change,
  label,
  today = 'День',
}: {
  period: CabinetPeriod;
  change: (p: CabinetPeriod) => void;
  label: string;
  today?: string;
}) {
  return (
    <ToggleButtonGroup
      className="periods"
      color="primary"
      size="small"
      exclusive
      value={period}
      aria-label={label}
      onChange={(_, next: CabinetPeriod | null) => {
        if (next !== null) change(next);
      }}
    >
      {cabinetPeriods.map((p) => (
        <ToggleButton key={p} value={p}>
          {p === 'today' ? today : periods[p]}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

export function ReportDisclosure({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Accordion variant="outlined" disableGutters className="report-disclosure">
      <AccordionSummary
        id={id}
        aria-controls={id + '-content'}
        expandIcon={
          <SvgIcon fontSize="small">
            <path d="m7.41 8.59 4.59 4.58 4.59-4.58L18 10l-6 6-6-6z" />
          </SvgIcon>
        }
      >
        {title}
      </AccordionSummary>
      <AccordionDetails>{children}</AccordionDetails>
    </Accordion>
  );
}

export function ReportUpdate({
  pending,
  compact,
  error,
  previous,
  retry,
}: {
  pending: boolean;
  compact?: boolean;
  error: Error | undefined;
  previous: boolean;
  retry: () => void;
}) {
  if (error)
    return (
      <Alert severity="warning" role="status" action={<Button onClick={retry}>Повторить</Button>}>
        {previous
          ? 'Не удалось обновить. Показаны прежние данные за указанные даты.'
          : 'Не удалось загрузить данные.'}
      </Alert>
    );
  return (
    <div className="report-update" role="status">
      {pending &&
        (previous
          ? compact
            ? 'Обновляем данные…'
            : 'Обновляем данные. Видны прежние.'
          : 'Загружаем данные…')}
    </div>
  );
}
