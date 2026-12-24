import Paper from '@mui/material/Paper';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';

import Typography from '@mui/material/Typography';

import { type CabinetSectionData } from '../../../../src/contracts/cabinet-report-section';

import { mediaLabels } from '../../shared/media-labels';
import { LiveValue } from '../../shared/ui/LiveValue';

import { count, liveCount, boundary, startCovered } from '../reportValues';

const ms = (v: number | null) =>
  v === null
    ? 'Нет замеров'
    : v < 1000
      ? Math.round(v) + ' мс'
      : (v / 1000).toLocaleString('ru', { maximumFractionDigits: 1 }) + ' с';
const forms = new Intl.PluralRules('ru');
function sampleCount(samples: string | undefined) {
  if (samples === undefined) return 'число измерений неизвестно';
  const form = forms.select(Number(samples.slice(-2)));
  const unit = form === 'one' ? 'измерение' : form === 'few' ? 'измерения' : 'измерений';
  return count(samples) + ' ' + unit;
}
export function ActivityTable({ data }: { data: CabinetSectionData<'activity'> }) {
  const t = data.total!;
  const media = startCovered(data.operationsStartedAt, data.through);
  return (
    <>
      <div className="summary-grid">
        {(
          [
            ['Обращения', count(t.requests)],
            [
              'С картинками',
              startCovered(data.requestsStartedAt, data.through) ? count(t.images) : 'Нет данных',
            ],
            [
              'С веб-поиском',
              startCovered(data.requestsStartedAt, data.through) ? count(t.web) : 'Нет данных',
            ],
            ['Среднее ожидание', ms(t.waitingMs), sampleCount(t.waitingCount)],
            ['Средняя обработка', ms(t.processingMs), sampleCount(t.processingCount)],
            ['Отказ по квоте', count(t.quota)],
          ] as const
        ).map(([label, v, samples]) => (
          <Paper variant="outlined" key={label}>
            <span>{label}</span>
            <strong>
              <LiveValue>{v}</LiveValue>
            </strong>
            {samples && (
              <small>
                <span className="visually-hidden"> · </span>
                <LiveValue>{samples}</LiveValue>
              </small>
            )}
          </Paper>
        ))}
      </div>
      <p>
        {boundary(data.requestsStartedAt, data.from, data.through) &&
          'Картинки и веб-поиск · ' + boundary(data.requestsStartedAt, data.from, data.through)}
      </p>
      <Typography component="h3" variant="h6">
        Исходы обращений
      </Typography>
      <dl className="report-list">
        {Object.entries({
          Доставлено: t.delivered,
          'Доставлено частично': t.partial,
          'Доставка неизвестна': t.unknown,
          'Сбой доставки': t.failed,
          'Переполнение очереди': t.queueFull,
          'Защита от флуда': t.flood,
          'Истёк срок': t.expired,
          Прервано: t.interrupted,
        }).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{liveCount(v)}</dd>
          </div>
        ))}
      </dl>
      <Typography component="h3" variant="h6">
        Работа модели
      </Typography>
      <TableContainer className="report-table-frame">
        <Table size="small" className="report-table">
          <TableHead>
            <TableRow>
              {['Исполнитель', 'Шаги', 'Вызовы', 'Ошибки', 'Инструменты'].map((v) => (
                <TableCell component="th" key={v}>
                  {v}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {(
              [
                ['Основная модель', t.main],
                ['Субагенты', t.subagents],
              ] as const
            ).map(([name, m]) => (
              <TableRow key={name}>
                <TableCell component="th">{name}</TableCell>
                {[m.steps, m.attempts, m.errors, m.tools].map((v, i) => (
                  <TableCell key={i}>{liveCount(v)}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <p>
        Подзадачи · запущено {liveCount(t.started)}, завершено {liveCount(t.finished)}
      </p>
      <Typography component="h3" variant="h6">
        Картинки и веб-поиск
      </Typography>
      <p>{boundary(data.operationsStartedAt, data.from, data.through)}</p>
      {media && (
        <>
          <dl className="report-list">
            {(
              [
                'photo_model',
                'image_order',
                'image_attempt',
                'image_result',
                'image_used',
                'delivered_photo',
                'delivered_slide',
                'search',
                'serper',
                'tavily',
                'page',
              ] as const
            ).map((k) => (
              <div key={k}>
                <dt>{mediaLabels[k]}</dt>
                <dd>
                  {liveCount(
                    data.operations
                      .filter((v) => v.operation === k)
                      .reduce((n, v) => n + v.count, 0),
                  )}
                </dd>
              </div>
            ))}
          </dl>
          {data.operations.length > 0 && (
            <TableContainer className="report-table-frame">
              <Table size="small" className="report-table">
                <TableHead>
                  <TableRow>
                    <TableCell component="th">Операция и источник</TableCell>
                    <TableCell component="th">Исход</TableCell>
                    <TableCell component="th">Число</TableCell>
                    <TableCell component="th">Среднее время</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.operations.map((r) => (
                    <TableRow key={[r.operation, r.source, r.outcome].join('/')}>
                      <TableCell component="th">
                        {mediaLabels[r.operation]}
                        {r.source && <small>{mediaLabels[r.source]}</small>}
                      </TableCell>
                      <TableCell>{mediaLabels[r.outcome]}</TableCell>
                      <TableCell>{liveCount(r.count)}</TableCell>
                      <TableCell>
                        <LiveValue>{ms(r.meanMs)}</LiveValue>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </>
      )}
    </>
  );
}
