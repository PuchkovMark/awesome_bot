import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { useId, useState } from 'react';
import type { Coverage, MemberReport } from '../../../../src/contracts/cabinet-participants';
import { LiveValue } from '../../shared/ui/LiveValue';

const intervalLabels: Record<Coverage, string> = {
  none: 'Нет наблюдений',
  partial: 'Учтена часть интервала',
  complete: 'Интервал учтён целиком',
};

const granularities = {
  hour: { axis: 'Часы', tick: { hour: '2-digit' }, detail: { hour: '2-digit', minute: '2-digit' } },
  day: { axis: 'Дни', tick: { day: 'numeric' }, detail: { day: 'numeric', month: 'long' } },
  month: { axis: 'Месяцы', tick: { month: 'short' }, detail: { month: 'long', year: 'numeric' } },
} as const;

export function MemberMovementChart({ data }: { data: MemberReport }) {
  const id = useId();
  const { points, granularity } = data;
  const [index, setIndex] = useState(points.length - 1);
  const currentIndex = Math.max(0, Math.min(index, points.length - 1));
  const current = points[currentIndex];
  if (!current) return <p>За этот период нет данных о движении участников.</p>;
  const grain = granularities[granularity];
  const tick = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', ...grain.tick });
  const detail = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', ...grain.detail });
  const highest = Math.max(0, ...points.map((p) => Math.max(p.joined ?? 0, p.departed ?? 0)));
  const ceiling = highest <= 1 ? 1 : Math.ceil(highest / 2) * 2;
  const ticks = ceiling === 1 ? [1, 0] : [ceiling, ceiling / 2, 0];
  const cadence = Math.ceil((points.length - 1) / 4) || 1;
  const selectedDate = detail.format(current.at);
  const counts = 'Вступили ' + (current.joined ?? '—') + ' · Ушли ' + (current.departed ?? '—');
  return (
    <Paper component="figure" variant="outlined" className="movement-chart" aria-labelledby={id}>
      <Typography component="figcaption" variant="subtitle1" className="visually-hidden" id={id}>
        Движение участников
      </Typography>
      <div className="movement-legend">
        <span>
          <i className="joined" />
          Вступили
        </span>
        <span>
          <i className="departed" />
          Ушли
        </span>
        {points.some((p) => p.coverage === 'none') && (
          <span>
            <i className="unobserved" />
            Нет данных
          </span>
        )}
        {points.some((p) => p.coverage === 'partial') && (
          <span>
            <i className="incomplete" />
            Часть интервала
          </span>
        )}
      </div>
      <div className="movement-plane">
        <div className="movement-scale" aria-hidden="true">
          {ticks.map((n) => (
            <span key={n}>{n.toLocaleString('ru-RU')}</span>
          ))}
        </div>
        <div className="movement-plot">
          <div className="movement-gridlines" aria-hidden="true">
            {ticks.map((n) => (
              <i key={n} />
            ))}
          </div>
          <div className="movement-columns" aria-hidden="true">
            {points.map((p, i) => (
              <div
                key={p.at}
                className={
                  'movement-column ' + p.coverage + (i === currentIndex ? ' selected' : '')
                }
              >
                {p.joined !== null && (
                  <i className="joined" style={{ height: (p.joined / ceiling) * 100 + '%' }} />
                )}
                {p.departed !== null && (
                  <i className="departed" style={{ height: (p.departed / ceiling) * 100 + '%' }} />
                )}
              </div>
            ))}
          </div>
          {highest === 0 && (
            <span className="movement-empty">
              {points.every((p) => p.coverage === 'none')
                ? 'Наблюдений за период нет'
                : 'Изменений с известным временем не зафиксировано'}
            </span>
          )}
          {points.length > 1 && (
            <Box
              component="input"
              type="range"
              className="movement-scrubber"
              aria-label="Интервал графика"
              aria-valuetext={
                selectedDate + ' UTC · ' + counts + ' · ' + intervalLabels[current.coverage]
              }
              min={0}
              max={points.length - 1}
              value={currentIndex}
              onChange={(e) => setIndex(Number(e.target.value))}
            />
          )}
        </div>
        <div
          className="movement-ticks"
          aria-hidden="true"
          style={{ gridTemplateColumns: 'repeat(' + points.length + ', minmax(0, 1fr))' }}
        >
          {points.map((p, i) => (
            <span key={p.at}>
              {i === points.length - 1 ||
              (i % cadence === 0 && (i === 0 || points.length - 1 - i >= cadence / 2))
                ? tick.format(p.at).replace(/\.$/, '')
                : ''}
            </span>
          ))}
        </div>
      </div>
      <div className="movement-axis">{grain.axis}, UTC</div>
      <div className="movement-reading">
        <strong>{selectedDate} UTC</strong>
        <span key={current.at}>
          Вступили <LiveValue>{current.joined ?? '—'}</LiveValue> · Ушли{' '}
          <LiveValue>{current.departed ?? '—'}</LiveValue>
        </span>
        {current.coverage === 'none' && <small>Нет наблюдений</small>}
      </div>
    </Paper>
  );
}
