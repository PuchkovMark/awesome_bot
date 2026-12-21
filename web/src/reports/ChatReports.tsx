import { ReadWarning } from '../shared/ui/ReadWarning';
import { CabinetErrorPage } from '../shared/ui/CabinetErrorPage';

import Paper from '@mui/material/Paper';

import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { PeriodButtons } from './ReportControls';
import { useLiveRead } from '../shared/live/useLiveRead';
import { useLiveStamp } from '../shared/live/LiveChanges';
import { useEffect, useEffectEvent, useState } from 'react';
import type { CabinetTarget } from '../../../src/contracts/cabinet-bot';
import {
  cabinetReportSection,
  type CabinetSectionResult,
} from '../../../src/contracts/cabinet-report-section';
import { type CabinetPeriod } from '../../../src/contracts/cabinet-reports';
import { CabinetError, type CabinetClient } from '../shared/api';

import { CoverageNotice, missingTokenMeasurement } from '../shared/ui/CoverageNotice';

import { utc, boundary } from './reportValues';
import { ActivityTable } from './activity/ActivityTable';
import { TokenTable } from './tokens/TokenTable';
import { HistoryChart, type Measure, measures } from './HistoryChart';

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
        return client.detail({ operation: 'local_report', ...target, section: kind }, signal);
      return cabinetReportSection(
        await client.detail({ operation: 'report', ...target }, signal),
        kind,
      );
    },
  );
  const state = read?.data;
  const denied =
    read?.error instanceof CabinetError &&
    ['forbidden', 'stale_request', 'sign_in_required'].includes(read.error.reason);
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
      {!state && read?.error && !denied ? (
        <CabinetErrorPage
          section={kind === 'tokens' ? 'отчёт о расходе токенов' : 'отчёт об активности'}
          retry={() => setRetry((v) => v + 1)}
        />
      ) : !state ? (
        <p role="status">{denied ? 'Доступ к этим данным закрыт.' : 'Загружаем отчёт…'}</p>
      ) : (
        <>
          <ReadWarning
            read={read}
            section={kind === 'tokens' ? 'отчёт о расходе токенов' : 'отчёт об активности'}
          />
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
