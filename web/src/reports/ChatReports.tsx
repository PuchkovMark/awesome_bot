import { useChoice } from '../app/cabinet-selection';
import Button from '@mui/material/Button';
import { ReadWarning } from '../shared/ui/ReadWarning';
import { CabinetErrorPage } from '../shared/ui/CabinetErrorPage';

import Paper from '@mui/material/Paper';
import Skeleton from '@mui/material/Skeleton';
import { LiveValuePeriod } from '../shared/ui/LiveValue';

import TextField from '@mui/material/TextField';
import { PeriodButtons } from './ReportControls';
import { useLiveRead } from '../shared/live/useLiveRead';
import { useLiveStamp } from '../shared/live/LiveChanges';
import { useLayoutEffect, useEffectEvent, useState, type ComponentProps } from 'react';
import type { CabinetTarget } from '../../../src/contracts/cabinet-bot';
import {
  cabinetReportSection,
  type CabinetSectionResult,
} from '../../../src/contracts/cabinet-report-section';
import { type CabinetPeriod } from '../../../src/contracts/cabinet-reports';
import { CabinetError, type CabinetClient } from '../shared/api';

import { CoverageNotice, missingTokenMeasurement } from '../shared/ui/CoverageNotice';

import { count, utc, boundary } from './reportValues';
import { ActivityTable } from './activity/ActivityTable';
import { TokenTable } from './tokens/TokenTable';
import { HistoryChart, measures } from './HistoryChart';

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
  const [metric, setMetric] = useChoice('metric', 'requests');
  const [destination, setDestination] = useChoice('destination', null);
  const { read, retry } = useBotReport(client, chat, view, kind, period);
  const state = read?.data ?? read?.previous;
  const pending = !read?.data && !read?.error;
  const denied =
    read?.error instanceof CabinetError &&
    ['forbidden', 'stale_request', 'sign_in_required'].includes(read.error.reason);
  const revoked = useEffectEvent((error: CabinetError) => onDenied?.(error));
  useLayoutEffect(() => {
    if (
      read?.error instanceof CabinetError &&
      ['forbidden', 'stale_request', 'sign_in_required'].includes(read.error.reason)
    )
      revoked(read.error);
  }, [read?.error]);
  return (
    <Paper
      component="section"
      variant="outlined"
      className="reports content-card"
      aria-label={kind === 'tokens' ? 'Расход токенов' : 'Активность беседы'}
    >
      <PeriodButtons period={period} change={setPeriod} label="Период UTC" today="Сегодня" />
      {kind === 'activity' && state?.report.total && (
        <TextField
          select
          size="small"
          label="Показатель"
          className="metric-picker"
          slotProps={{ select: { native: true } }}
          value={metric}
          onChange={(e) => {
            setMetric(e.target.value as typeof metric);
            setDestination(null);
          }}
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
      <div className="report-body" aria-busy={pending || !!read?.refreshing}>
        {denied ? (
          <p role="status">Доступ к этим данным закрыт.</p>
        ) : !read?.data && read?.error ? (
          <CabinetErrorPage
            section={kind === 'tokens' ? 'отчёт о расходе токенов' : 'отчёт об активности'}
            retry={retry}
          />
        ) : pending && state ? (
          <span role="status" className="report-wait">
            Загружаем отчёт…
          </span>
        ) : pending ? (
          <div role="status" className="report-loading">
            Загружаем отчёт…
            <Skeleton variant="text" width="55%" animation={false} />
            <Skeleton variant="rounded" height={180} animation={false} />
            <Skeleton variant="rounded" height={140} animation={false} />
          </div>
        ) : null}
        {state && !denied && (
          <div
            className="report-values"
            data-switching={pending}
            inert={!read?.data}
            aria-hidden={!read?.data}
          >
            <LiveValuePeriod value={state.report.period}>
              {read?.refreshing && (
                <span role="status" className="refresh-note">
                  Обновляем отчёт…
                </span>
              )}
              <ReadWarning
                read={read}
                section={kind === 'tokens' ? 'отчёт о расходе токенов' : 'отчёт об активности'}
              />
              {read?.error && read.data && <Button onClick={retry}>Повторить</Button>}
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
                  {destination === 'delivered' && state.section === 'activity' && (
                    <p className="delivery-total">
                      Доставлено за период <strong>{count(state.report.total.delivered)}</strong>
                    </p>
                  )}
                  <HistoryChart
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
            </LiveValuePeriod>
          </div>
        )}
      </div>
    </Paper>
  );
}

export function SelectedReport(
  props: Omit<ComponentProps<typeof ChatReports>, 'period' | 'setPeriod'>,
) {
  const [period, setPeriod] = useChoice('report', 'today');
  return <ChatReports {...props} period={period} setPeriod={setPeriod} />;
}

export function useBotReport(
  client: CabinetClient,
  chat: CabinetTarget,
  view: 'local' | 'owner',
  kind: 'activity' | 'tokens',
  period: CabinetPeriod,
) {
  const [retry, setRetry] = useState(0);
  const stamp = useLiveStamp('reports');
  const scope = ['report', view, chat.chatId, chat.generation, kind].join('/');
  const read = useLiveRead(
    scope + '/' + period,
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
    scope,
  );
  return { read, retry: () => setRetry((v) => v + 1) };
}
