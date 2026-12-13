import IconButton from '@mui/material/IconButton';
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

export function RefreshReport({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconButton aria-label={label} title={label} onClick={onClick} color="primary" size="medium">
      <SvgIcon fontSize="small">
        <path d="M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 7.93 9h-2.02A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4z" />
      </SvgIcon>
    </IconButton>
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
