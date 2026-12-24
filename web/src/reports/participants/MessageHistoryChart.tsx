import { useState } from 'react';
import { useTheme } from '@mui/material/styles';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { LineChart } from '@mui/x-charts/LineChart';
import type {
  MemberReport,
  MessageCount,
  MessageTimeline,
} from '../../../../src/contracts/cabinet-participants';
import { ReportDisclosure } from '../ReportControls';
import { LiveValue } from '../../shared/ui/LiveValue';

const number = new Intl.NumberFormat('ru-RU');
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
function describe(point: MessageCount | undefined) {
  if (!point) return null;
  if (point.count === null) return 'Нет данных';
  return number.format(point.count);
}

export default function MessageHistoryChart({
  data,
  timeline,
  title = 'Число сообщений в беседе',
  hideTotal = false,
}: {
  data: Pick<MemberReport, 'granularity' | 'period' | 'from'>;
  title?: string;
  hideTotal?: boolean;
  timeline: MessageTimeline;
}) {
  const [weekdaysSelected, setByWeekday] = useState(false);
  const canGroup = data.period === 'month' || data.period === 'year';
  const byWeekday = canGroup && weekdaysSelected;
  const theme = useTheme();
  const format = new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    ...(data.granularity === 'hour'
      ? { hour: '2-digit', minute: '2-digit' }
      : data.granularity === 'month'
        ? { month: 'short' }
        : data.period === 'week'
          ? { weekday: 'short' }
          : { day: 'numeric', month: 'short' }),
  });
  const details = new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    ...(data.granularity === 'hour'
      ? { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }
      : data.granularity === 'month'
        ? { month: 'long', year: 'numeric' }
        : { day: 'numeric', month: 'long', weekday: 'short' }),
  });
  const rows = byWeekday
    ? timeline.weekdays.map((p, i) => ({ ...p, label: weekdays[i]!, detail: weekdays[i]! }))
    : timeline.points.map((p) => ({
        ...p,
        label: format.format(p.at),
        detail: details.format(p.at),
      }));
  const known = timeline.total.count;
  return (
    <div className="message-history">
      <div className="message-history-summary">
        {!hideTotal && (
          <div>
            <Typography variant="overline">Учтено сообщений</Typography>
            <Typography component="p" variant="h4">
              <LiveValue>{known === null ? '—' : number.format(known)}</LiveValue>
            </Typography>
          </div>
        )}
        {canGroup && (
          <ToggleButtonGroup
            size="small"
            exclusive
            color="primary"
            value={byWeekday ? 'weekday' : 'calendar'}
            aria-label="Разрез сообщений"
            onChange={(_, v: 'calendar' | 'weekday' | null) => {
              if (v) setByWeekday(v === 'weekday');
            }}
          >
            <ToggleButton value="calendar">По датам</ToggleButton>
            <ToggleButton value="weekday">По дням недели</ToggleButton>
          </ToggleButtonGroup>
        )}
      </div>
      {known === null ? (
        <Typography color="text.secondary">За этот период нет подтверждённых данных.</Typography>
      ) : (
        <>
          <LineChart
            key={byWeekday ? 'weekdays' : 'calendar'}
            height={225}
            title={title}
            hideLegend
            skipAnimation
            grid={{ horizontal: true }}
            margin={{ left: 4, right: 16, top: 10, bottom: 4 }}
            xAxis={[
              {
                scaleType: 'point',
                data: rows.map((_, i) => i),
                valueFormatter: (i: number | null, ctx) => {
                  const row = i == null ? undefined : rows[i];
                  return (ctx.location === 'tooltip' ? row?.detail : row?.label) ?? '';
                },
                tickLabelInterval: 'auto',
                height: 32,
              },
            ]}
            yAxis={[{ min: 0, tickMinStep: 1, width: 'auto' }]}
            series={[
              {
                id: 'messages',
                label: 'Сообщения',
                data: rows.map((p) => p.count),
                color: theme.palette.primary.main,
                curve: 'linear',
                connectNulls: false,
                showMark: true,
                valueFormatter: (_, ctx) => describe(rows[ctx.dataIndex]),
              },
            ]}
          />
          <Typography variant="caption" color="text.secondary">
            {byWeekday ? 'Сумма по каждому дню недели за выбранный период.' : 'Время UTC.'}
            {rows.some((p) => p.count === null) && ' Разрыв линии означает отсутствие наблюдений.'}
          </Typography>
          <ReportDisclosure title="Значения графика">
            <dl className="report-list">
              {rows.map((p) => (
                <div key={p.detail}>
                  <dt>{p.detail}</dt>
                  <dd>
                    <LiveValue>
                      {p.count === null ? 'Нет данных' : number.format(p.count)}
                    </LiveValue>
                  </dd>
                </div>
              ))}
            </dl>
          </ReportDisclosure>
        </>
      )}
    </div>
  );
}
