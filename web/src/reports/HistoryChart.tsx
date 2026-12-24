import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Paper from '@mui/material/Paper';

import { useRef, useState } from 'react';

import { type CabinetReport } from '../../../src/contracts/cabinet-reports';

import { LiveValue } from '../shared/ui/LiveValue';

import { count, utc } from './reportValues';

export const measures = {
  requests: 'Обращения',
  images: 'С картинками',
  web: 'С веб-поиском',
  waiting: 'Среднее ожидание, мс',
  processing: 'Средняя обработка, мс',
  errors: 'Ошибки модели',
  quota: 'Отказы по квоте',
  partial: 'Частичная доставка',
  unknown: 'Неизвестная доставка',
  tokens: 'Токены',
};
export type Measure = keyof typeof measures;
export function HistoryChart({
  data,
  measure,
}: {
  data: Pick<CabinetReport, 'granularity'> & {
    points: (Partial<CabinetReport['points'][number]> & { at: number })[];
  };
  measure: Measure;
}) {
  const rows = data.points;
  const max = Math.max(1, ...rows.map((p) => Number(p[measure] ?? 0)));
  const [selected, select] = useState<number | null>(null);
  const active = rows.find((p) => p.at === selected) ?? rows.at(-1);
  if (selected !== null && active?.at !== selected) select(null);
  const bars = useRef<HTMLDivElement>(null);
  const index = active ? rows.indexOf(active) : -1;
  function step(position: number, focus = false) {
    const item = rows[position];
    if (!item) return;
    select(item.at);
    if (focus) bars.current?.querySelectorAll('button')[position]?.focus({ preventScroll: true });
  }
  const unit = { hour: 'час', day: 'день', month: 'месяц' }[data.granularity];
  const label = (at: number) =>
    utc(
      at,
      data.granularity === 'hour'
        ? { hour: '2-digit', minute: '2-digit' }
        : data.granularity === 'day'
          ? { day: 'numeric', month: 'short' }
          : { month: 'short' },
    );
  return (
    <Paper component="figure" variant="outlined" className="usage-chart">
      <figcaption aria-live="polite" aria-atomic="true">
        {active && (
          <>
            <span>{label(active.at)} UTC</span>{' '}
            <strong key={active.at}>
              <LiveValue>
                {active[measure] == null ? 'Нет данных' : count(active[measure]!)}
              </LiveValue>
            </strong>
          </>
        )}
      </figcaption>
      <div
        ref={bars}
        className="chart-bars"
        role="group"
        onKeyDown={(event) => {
          const next =
            event.key === 'ArrowLeft'
              ? index - 1
              : event.key === 'ArrowRight'
                ? index + 1
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? rows.length - 1
                    : undefined;
          if (next === undefined) return;
          event.preventDefault();
          step(next, true);
        }}
        aria-label={measures[measure]}
      >
        {rows.map((p) => {
          const value = p[measure] ?? null;
          return (
            <ButtonBase
              disableRipple
              key={p.at}
              className={value === null ? 'missing' : undefined}
              aria-label={label(p.at) + ' UTC, ' + (value === null ? 'нет данных' : count(value))}
              tabIndex={p === active ? 0 : -1}
              aria-pressed={p === active}
              onFocus={() => select(p.at)}
              onClick={() => select(p.at)}
              onMouseEnter={() => {
                if (!bars.current?.contains(document.activeElement)) select(p.at);
              }}
            >
              <i
                style={{
                  height: value === null ? '0' : Math.max(2, (Number(value) / max) * 100) + '%',
                }}
              />
            </ButtonBase>
          );
        })}
      </div>
      {rows.length > 0 && (
        <div className="chart-axis">
          <span>{label(rows[0]!.at)}</span>
          <span>{label(rows[rows.length - 1]!.at)}</span>
        </div>
      )}
      {rows.length > 1 && (
        <div className="chart-steps">
          <Button tabIndex={-1} disabled={index <= 0} onClick={() => step(index - 1)}>
            Предыдущий {unit}
          </Button>
          <Button tabIndex={-1} disabled={index >= rows.length - 1} onClick={() => step(index + 1)}>
            Следующий {unit}
          </Button>
        </div>
      )}
    </Paper>
  );
}
