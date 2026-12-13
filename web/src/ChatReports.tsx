import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Paper from '@mui/material/Paper';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { PeriodButtons } from './ReportControls';
import { useLiveRead } from './shared/live/useLiveRead';
import { useLiveStamp } from './shared/live/LiveChanges';
import { useEffect, useEffectEvent, useState } from 'react';
import type { CabinetTarget } from '../../src/contracts/cabinet-bot';
import {
  cabinetReportSection,
  type CabinetSectionData,
  type CabinetSectionResult,
} from '../../src/contracts/cabinet-report-section';
import {
  type CabinetPeriod,
  type CabinetReport,
  type TokenAmounts,
  type SplitAmounts,
} from '../../src/contracts/cabinet-reports';
import { CabinetError, type CabinetClient } from './shared/api';
import { mediaLabels } from './shared/media-labels';
import { LiveValue } from './shared/ui/LiveValue';
import { CoverageNotice, missingTokenMeasurement } from './shared/ui/CoverageNotice';

const format = new Intl.NumberFormat('ru');
const count = (value: string | number) =>
  format.format(typeof value === 'number' ? value : BigInt(value));
const liveCount = (value: string | number) => <LiveValue>{count(value)}</LiveValue>;
const utc = (at: number, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('ru', { ...options, timeZone: 'UTC' }).format(at);
const boundary = (start: number | null, from: number, through: number) =>
  start === null || start > through
    ? 'Нет данных за период'
    : start > from
      ? 'Данные с ' +
        utc(start, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) +
        ' UTC'
      : '';
const ms = (v: number | null) =>
  v === null
    ? 'Нет замеров'
    : v < 1000
      ? Math.round(v) + ' мс'
      : (v / 1000).toLocaleString('ru', { maximumFractionDigits: 1 }) + ' с';
const measures = {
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
type Measure = keyof typeof measures;
function HistoryChart({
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
  const [index, setIndex] = useState<number | null>(null);
  const active = rows[index ?? rows.length - 1];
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
      <figcaption>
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
      <div className="chart-bars" role="group" aria-label={measures[measure]}>
        {rows.map((p, i) => {
          const value = p[measure] ?? null;
          return (
            <ButtonBase
              disableRipple
              key={p.at}
              className={value === null ? 'missing' : undefined}
              aria-label={label(p.at) + ' UTC, ' + (value === null ? 'нет данных' : count(value))}
              aria-pressed={i === (index ?? rows.length - 1)}
              onFocus={() => setIndex(i)}
              onClick={() => setIndex(i)}
              onMouseEnter={() => setIndex(i)}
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
    </Paper>
  );
}
function TokenCells({ value }: { value: TokenAmounts }) {
  const cell = (n: string, missing: string) => (
    <TableCell>
      {liveCount(n)}
      {missing !== '0' && <small>Без замера · {liveCount(missing)}</small>}
    </TableCell>
  );
  return (
    <>
      {cell(value.input, value.unknownInput)}
      {cell(value.output, value.unknownOutput)}
    </>
  );
}
function SplitTokens({ data }: { data: CabinetSectionData<'tokens'> }) {
  const split = data.split;
  const cell = (t: SplitAmounts, key: 'input' | 'output') => {
    const missing = key === 'input' ? t.unknownInput : t.unknownOutput;
    if (missing !== '0' && missing === t.attempts) return <TableCell>Нет данных</TableCell>;
    return (
      <TableCell>
        {liveCount(t[key])}
        {missing !== '0' && <small>Без замера · {liveCount(missing)}</small>}
      </TableCell>
    );
  };
  return (
    <>
      <Typography component="h3" variant="h6">
        Картинки и веб-поиск
      </Typography>
      <p>{boundary(split.startedAt, data.from, data.through)}</p>
      {startCovered(split.startedAt, data.through) && (
        <>
          <TableContainer className="report-table-frame">
            <Table size="small" className="report-table">
              <TableHead>
                <TableRow>
                  <TableCell component="th">Попытки модели</TableCell>
                  <TableCell component="th">Вход</TableCell>
                  <TableCell component="th">Выход</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {(
                  [
                    ['Только картинки', split.image],
                    ['Только веб-поиск', split.web],
                    ['Картинки и веб-поиск', split.both],
                  ] as const
                ).map(([name, v]) => (
                  <TableRow key={name}>
                    <TableCell component="th">{name}</TableCell>
                    {cell(v, 'input')}
                    {cell(v, 'output')}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <Typography component="h3" variant="h6">
            Внешний генератор изображений
          </Typography>
          <TableContainer className="report-table-frame">
            <Table size="small" className="report-table">
              <TableHead>
                <TableRow>
                  <TableCell component="th">Источник расхода</TableCell>
                  <TableCell component="th">Вход</TableCell>
                  <TableCell component="th">Выход</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                <TableRow>
                  <TableCell component="th">Генератор · отдельно от модели</TableCell>
                  {cell(split.generator, 'input')}
                  {cell(split.generator, 'output')}
                </TableRow>
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
    </>
  );
}
function TokenTable({ data }: { data: CabinetSectionData<'tokens'> }) {
  const t = data.total!;
  return (
    <>
      <Typography component="h3" variant="h6">
        Подтверждённый расход
      </Typography>
      <TableContainer className="report-table-frame">
        <Table size="small" className="report-table">
          <TableHead>
            <TableRow>
              <TableCell component="th">Работа</TableCell>
              <TableCell component="th">Вход</TableCell>
              <TableCell component="th">Выход</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(
              [
                ['Все попытки', t.tokens],
                ['Основная модель', t.main.tokens],
                ['Субагенты', t.subagents.tokens],
                ['Из них на фоновую работу', t.background],
                ['Самостоятельные реплики', t.initiative],
              ] as const
            ).map(([name, v]) => (
              <TableRow key={name}>
                <TableCell component="th">{name}</TableCell>
                <TokenCells value={v} />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <p>Полностью доставленные самостоятельные реплики · {liveCount(t.initiativeDelivered)}</p>
      <SplitTokens data={data} />
    </>
  );
}
function ActivityTable({ data }: { data: CabinetSectionData<'activity'> }) {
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
            ['Среднее ожидание', ms(t.waitingMs)],
            ['Средняя обработка', ms(t.processingMs)],
            ['Отказ по квоте', count(t.quota)],
          ] as const
        ).map(([label, v]) => (
          <Paper variant="outlined" key={label}>
            <span>{label}</span>
            <strong>
              <LiveValue>{v}</LiveValue>
            </strong>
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
function startCovered(at: number | null, through: number) {
  return at !== null && at <= through;
}

function ReportCoverage({ result }: { result: CabinetSectionResult }) {
  const { report: data, section: kind } = result;
  const source = (name: string, start: number | null) => ({
    name,
    start,
    from: data.from,
    through: data.through,
  });
  const sources = [
    source(kind === 'tokens' ? 'расхода токенов' : 'активности беседы', data.startedAt),
  ];
  let missingTokens = false;
  if (kind === 'tokens' && data.total) {
    sources.push(source('расхода на картинки и веб-поиск', data.split.startedAt));
    const { tokens, main, subagents, background, initiative } = data.total;
    const { image, web, both, generator } = data.split;
    missingTokens =
      data.points.some((p) => p.incomplete) ||
      [
        tokens,
        main.tokens,
        subagents.tokens,
        background,
        initiative,
        image,
        web,
        both,
        generator,
      ].some(missingTokenMeasurement);
  } else if (kind === 'activity' && data.total) {
    sources.push(
      source('обращений с картинками и веб-поиском', data.requestsStartedAt),
      source('операций с картинками и веб-поиском', data.operationsStartedAt),
    );
  }
  return <CoverageNotice sources={sources} missingTokens={missingTokens} />;
}
export function ChatReports({
  chat,
  client,
  kind,
  period,
  setPeriod,
  view = 'owner',
  onDenied,
}: {
  chat: CabinetTarget;
  view?: 'owner' | 'local';
  onDenied?: (error: CabinetError) => void;
  client: CabinetClient;
  kind: 'activity' | 'tokens';
  period: CabinetPeriod;
  setPeriod: (p: CabinetPeriod) => void;
}) {
  const [retry, setRetry] = useState(0),
    [metric, setMetric] = useState<Exclude<Measure, 'tokens'>>('requests');
  const stamp = useLiveStamp('reports');
  const read = useLiveRead(
    ['report', view, chat.chatId, chat.generation, kind, period].join('/'),
    stamp === undefined ? undefined : stamp + '/' + retry,
    async (_, signal) => {
      const target = { chatId: chat.chatId, generation: chat.generation, period };
      if (view === 'local')
        return client.detail<CabinetSectionResult>(
          { operation: 'local_report', ...target, section: kind },
          signal,
        );
      return cabinetReportSection(
        await client.detail<CabinetReport>({ operation: 'report', ...target }, signal),
        kind,
      );
    },
  );
  const state = read?.data ?? read?.error?.message ?? 'Загружаем отчёт…';
  const revoked = useEffectEvent((error: CabinetError) => onDenied?.(error));
  useEffect(() => {
    if (
      read?.error instanceof CabinetError &&
      ['forbidden', 'stale_request', 'sign_in_required'].includes(read.error.reason)
    )
      revoked(read.error);
  }, [read?.error]);
  return (
    <Paper component="section" variant="outlined" className="reports content-card">
      <Typography component="h2" variant="h5">
        {kind === 'tokens' ? 'Расход токенов' : 'Активность беседы'}
      </Typography>
      <PeriodButtons period={period} change={setPeriod} label="Период UTC" today="Сегодня" />
      {typeof state === 'string' ? (
        <p role="status">
          {state}{' '}
          {state !== 'Загружаем отчёт…' && (
            <Button onClick={() => setRetry((v) => v + 1)}>Повторить</Button>
          )}
        </p>
      ) : (
        <>
          <ReportCoverage result={state} />
          <p>
            {utc(state.report.from, { day: 'numeric', month: 'long', year: 'numeric' })} —{' '}
            {utc(state.report.through, {
              day: 'numeric',
              month: 'long',
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            UTC
          </p>
          {boundary(state.report.startedAt, state.report.from, state.report.through) && (
            <p>{boundary(state.report.startedAt, state.report.from, state.report.through)}</p>
          )}
          {state.report.total && (
            <>
              {kind === 'activity' && (
                <TextField
                  select
                  size="small"
                  label="Показатель"
                  className="metric-picker"
                  slotProps={{ select: { native: true } }}
                  value={metric}
                  onChange={(e) => setMetric(e.target.value as typeof metric)}
                >
                  {(
                    [
                      'requests',
                      'images',
                      'web',
                      'waiting',
                      'processing',
                      'errors',
                      'quota',
                      'partial',
                      'unknown',
                    ] as const
                  ).map((v) => (
                    <option key={v} value={v}>
                      {measures[v]}
                    </option>
                  ))}
                </TextField>
              )}
              <HistoryChart
                key={period + kind + metric}
                data={state.report}
                measure={kind === 'tokens' ? 'tokens' : metric}
              />
              {state.section === 'activity' ? (
                <ActivityTable data={state.report} />
              ) : (
                <TokenTable data={state.report} />
              )}
            </>
          )}
        </>
      )}
    </Paper>
  );
}
