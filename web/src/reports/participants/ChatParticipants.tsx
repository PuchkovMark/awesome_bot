import {
  CabinetSelection,
  firstPage,
  useChoice,
  useDirectoryPosition,
} from '../../app/cabinet-selection';
import Button from '@mui/material/Button';
import './member-card.css';
import { CabinetSession } from '../../app/CabinetNavigation';
import { MemberCard } from './MemberCard';
import { MemberDirectory } from './MemberDirectory';
import Alert from '@mui/material/Alert';

import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { PeriodButtons, RefreshReport, ReportDisclosure, ReportUpdate } from '../ReportControls';
import { useContext, lazy, memo, Suspense, useId, useMemo, useState } from 'react';

import {
  dateTime,
  fmt,
  MessageCheckNotice,
  memberSources,
  type SectionProps,
  type ReportProps,
} from './MemberCoverage';
import type { MemberSort } from '../../../../src/contracts/cabinet-participants';

import type { CabinetPeriod } from '../../../../src/contracts/cabinet-reports';

import { CoverageNotice, missingTokenMeasurement } from '../../shared/ui/CoverageNotice';

import { MemberAccess } from './MemberAccess';
import { useReport } from './useReport';

const MemberActivityTable = lazy(() => import('./MemberActivityTable'));
const categories = {
  messages: 'Сообщения',
  requests: 'Обращения к боту',
  tokens: 'Токены',
} as const;
const periodNames = {
  today: 'сегодня',
  week: 'за эту неделю',
  month: 'за этот месяц',
  year: 'за этот год',
} as const;

function useActivityReport({ client, chat, view, denied }: SectionProps, visible: boolean) {
  const [period, setPeriod] = useChoice('members', 'today');
  const [page, setPage] = useChoice('page', firstPage());
  const query = useMemo(
    () =>
      ({
        operation: 'members',
        section: 'activity',
        chatId: chat.chatId,
        generation: chat.generation,
        view,
        period,
        ...page,
      }) as const,
    [chat.chatId, chat.generation, view, period, page],
  );
  const { data, previous, refresh, error, refreshing } = useReport(client, query, denied, visible);
  const count = data?.totalMembers;
  const lastOffset =
    count === undefined ? page.offset : Math.max(0, Math.ceil(count / page.limit) - 1) * page.limit;
  if (page.offset > lastOffset) setPage({ ...page, offset: lastOffset });
  return {
    report: data ?? previous,
    loading: !data && !error,
    stale: error,
    refreshing,
    error: !data ? error?.message : undefined,
    refresh,
    period,
    setPeriod,
    page,
    setPage,
  };
}
const ActivitySection = memo(function ActivitySection({
  report,
  loading,
  stale,
  refreshing,
  error,
  refresh,
  period,
  setPeriod,
  page,
  setPage,
  titleId,
  restore,
  jump,
}: ReturnType<typeof useActivityReport> & {
  titleId: string;
  restore: (table: HTMLElement) => void;
  jump?: () => void;
}) {
  const snapshot = report?.period === period ? { asOf: report.through } : {};
  function changePeriod(p: CabinetPeriod) {
    if (period === p) return;
    setPeriod(p);
    setPage(({ sort, direction, limit, directory }) => ({
      sort,
      direction,
      limit,
      ...(directory && { directory }),
      offset: 0,
    }));
  }
  function sortBy(sort: MemberSort) {
    setPage((prev) => ({
      ...prev,
      sort,
      direction: prev.sort === sort && prev.direction === 'desc' ? 'asc' : 'desc',
      offset: 0,
      ...snapshot,
    }));
  }
  return (
    <Paper
      component="section"
      variant="outlined"
      className="member-report-block"
      aria-labelledby={titleId}
    >
      <div className="directory-title">
        <Typography component="h3" variant="h6" id={titleId} tabIndex={-1}>
          {report?.forms ? 'Анкеты сейчас' : 'Активность участников'}
        </Typography>
        {jump && (
          <Button size="small" onClick={jump} aria-label="Динамика беседы">
            Динамика<span className="directory-detail"> беседы</span>
          </Button>
        )}
      </div>
      <MemberDirectory page={page} change={setPage} report={report} />
      <Typography component="h4" variant="subtitle1">
        Активность за период
      </Typography>
      <div className="member-toolbar">
        <PeriodButtons period={period} change={changePeriod} label="Период таблицы" />
        <RefreshReport onClick={refresh} label="Обновить таблицу" />
      </div>
      <div className="member-update">
        <ReportUpdate
          compact
          pending={loading || !!refreshing}
          error={stale}
          previous={!!report}
          retry={refresh}
        />
        {report && (
          <p className="member-period-note">
            {!report.forms && <>Сообщения, обращения и токены {periodNames[report.period]} </>}
            <strong>{dateTime.formatRange(report.from, report.through)} UTC</strong>
          </p>
        )}
      </div>
      {report && (
        <>
          <CoverageNotice
            sources={memberSources(report, ['messages', 'requests', 'tokens'])}
            missingTokens={report.members.some(
              (row) => missingTokenMeasurement(row.model) || missingTokenMeasurement(row.generator),
            )}
          />

          <MessageCheckNotice report={report} />
        </>
      )}
      <Suspense fallback={<p role="status">Загружаем таблицу…</p>}>
        <MemberActivityTable
          data={report}
          restore={restore}
          loading={loading}
          error={error}
          page={page}
          titleId={titleId}
          periodLabel={periodNames[period]}
          onSort={sortBy}
          onPage={(n) => setPage((prev) => ({ ...prev, offset: n * prev.limit, ...snapshot }))}
          onSize={(limit) => setPage((prev) => ({ ...prev, limit, offset: 0, ...snapshot }))}
        />
      </Suspense>
      {report && (
        <>
          <p className="member-note">
            Последнее сообщение указано за всю доступную историю беседы.
          </p>
          <ReportDisclosure title="Начало сбора по показателям">
            <dl className="report-list">
              {(['messages', 'requests', 'tokens'] as const).map((k) => (
                <div key={k}>
                  <dt>{categories[k]}</dt>
                  <dd>{report.starts[k] === null ? 'Нет данных' : fmt(report.starts[k])}</dd>
                </div>
              ))}
            </dl>
          </ReportDisclosure>
        </>
      )}
    </Paper>
  );
});

function ParticipantReports(props: SectionProps) {
  const activityTitle = useId();
  const selection = useContext(CabinetSelection);
  const session = useContext(CabinetSession);
  const selected = session?.member;
  const activity = useActivityReport(props, !selected);
  const position = useDirectoryPosition(selected, activity.report);
  return (
    <>
      {selected && (
        <MemberCard
          key={selected}
          denied={props.denied}
          client={props.client}
          chat={props.chat}
          view={props.view}
          user={selected}
          initialPeriod={activity.period}
          back={() => session.openMember?.()}
        />
      )}
      <div hidden={!!selected} onFocusCapture={position.remember}>
        <p ref={position.notice} role="status" className="person-return" />
        <ActivitySection
          {...activity}
          restore={position.restore}
          titleId={activityTitle}
          {...(selection && {
            jump: () =>
              selection.open('conversation', {
                messages: activity.period,
                movements: activity.period,
                destination: 'messages',
              }),
          })}
        />
      </div>
    </>
  );
}
export function ChatParticipants(props: ReportProps) {
  const [failure, deny] = useState('');
  return (
    <section className="participant-report" aria-label="Участники">
      {failure ? (
        <Alert severity="error">{failure}</Alert>
      ) : (
        <MemberAccess {...props} deny={props.onDenied ?? ((error) => deny(error.message))}>
          <ParticipantReports
            {...props}
            denied={props.onDenied ?? ((error) => deny(error.message))}
          />
        </MemberAccess>
      )}
    </section>
  );
}
