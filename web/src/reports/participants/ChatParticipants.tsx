import Button from '@mui/material/Button';
import './member-card.css';
import { CabinetSession } from '../../app/CabinetNavigation';
import { MemberCard } from './MemberCard';
import { MemberDirectory } from './MemberDirectory';
import Alert from '@mui/material/Alert';

import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { PeriodButtons, RefreshReport, ReportDisclosure } from '../ReportControls';
import {
  useContext,
  lazy,
  memo,
  Suspense,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { type CabinetClient } from '../../shared/api';
import type {
  MemberReport,
  MemberPage,
  MemberSort,
} from '../../../../src/contracts/cabinet-participants';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { CabinetPeriod } from '../../../../src/contracts/cabinet-reports';

import { MemberMovementChart } from './MemberMovementChart';
import { LiveValue } from '../../shared/ui/LiveValue';
import {
  CoverageNotice,
  missingTokenMeasurement,
  type CoverageSource,
} from '../../shared/ui/CoverageNotice';

import { MemberAccess } from './MemberAccess';
import { useReport } from './useReport';

const MemberActivityTable = lazy(() => import('./MemberActivityTable'));
const MessageHistoryChart = lazy(() => import('./MessageHistoryChart'));
const categories = {
  messages: 'Сообщения',
  requests: 'Обращения к боту',
  tokens: 'Токены',
} as const;
const dateTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const fmt = (at: number) => dateTime.format(at) + ' UTC';

function MessageCheckNotice({ report }: { report: MemberReport }) {
  const checks = report.messageChecks;
  if (!checks) return null;
  const { confirmed, pending, unavailable, excluded, expired } = checks;
  if (!pending && !unavailable && !excluded && !expired) return null;
  const parts = [
    confirmed === null
      ? 'Пока нет подтверждённого итога'
      : 'Подтверждено ' + confirmed.toLocaleString('ru-RU'),
    pending > 0 && 'ждут сверки с VK ' + pending.toLocaleString('ru-RU'),
    unavailable > 0 && 'VK не вернул ' + unavailable.toLocaleString('ru-RU'),
    excluded > 0 && 'исключено после проверки ' + excluded.toLocaleString('ru-RU'),
  ];
  return (
    <p className="member-note" role="status">
      {parts.filter(Boolean).join(', ')}.
      {expired && ' Для части периода истёк срок хранения сообщений.'}
    </p>
  );
}

function Movements({ data }: { data: MemberReport }) {
  const n = data.total;
  return (
    <>
      <p className="member-snapshot">
        {data.people === null || data.snapshotAt === null ? (
          'Численность неизвестна'
        ) : (
          <>
            Участников{' '}
            <strong>
              <LiveValue>{data.people.toLocaleString('ru-RU')}</LiveValue>
            </strong>{' '}
            · сверка {fmt(data.snapshotAt)}
          </>
        )}
        {data.snapshotAt !== null && !data.rosterComplete && ' · требуется новая сверка'}
      </p>
      {n && (
        <dl className="movement-totals">
          <div>
            <dt>Вступления</dt>
            <dd>
              <LiveValue>{n.joined}</LiveValue>
            </dd>
            <dd>
              <LiveValue>{n.joinedPeople}</LiveValue> чел.
            </dd>
          </div>
          <div>
            <dt>Уходы</dt>
            <dd>
              <LiveValue>{n.departed}</LiveValue>
            </dd>
            <dd>
              <LiveValue>{n.departedPeople}</LiveValue> чел.
            </dd>
          </div>
          <div>
            <dt>Прирост</dt>
            <dd>
              <LiveValue>{n.net > 0 ? '+' + n.net : n.net}</LiveValue>
            </dd>
          </div>
        </dl>
      )}
      <MemberMovementChart key={data.period + '/' + data.from} data={data} />
      {n && (
        <p className="member-note">
          Добровольных выходов <LiveValue>{n.voluntary}</LiveValue> · Исключений{' '}
          <LiveValue>{n.removed}</LiveValue>
        </p>
      )}
      {data.intervals.length > 0 && (
        <ReportDisclosure title="Изменения между полными сверками">
          <p>
            Точное время неизвестно. В итоги входят изменения, чей интервал целиком попал в
            выбранный период.
          </p>
          <ul>
            {data.intervals.map((i) => (
              <li key={i.from + '/' + i.through}>
                {fmt(i.from)} — {fmt(i.through)} · вступили <LiveValue>{i.joined}</LiveValue>, ушли{' '}
                <LiveValue>{i.departed}</LiveValue>
              </li>
            ))}
          </ul>
        </ReportDisclosure>
      )}
    </>
  );
}

type ReportProps = {
  client: CabinetClient;
  chat: CabinetTarget & { title?: string | null };
  view: 'local' | 'owner';
};
type SectionProps = ReportProps & { denied: (message: string) => void };
const periodNames = {
  today: 'сегодня',
  week: 'за эту неделю',
  month: 'за этот месяц',
  year: 'за этот год',
} as const;

// Пока меняется период, соседний блок остаётся на прежнем месте страницы.
function useReportHeight(loading: boolean) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || loading || typeof ResizeObserver === 'undefined') return;
    const measure = () =>
      element.style.setProperty('--report-height', element.getBoundingClientRect().height + 'px');
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [loading]);
  return ref;
}
function useChartReport(
  { client, chat, view, denied }: SectionProps,
  section: 'messages' | 'movements',
) {
  const [period, setPeriod] = useState<CabinetPeriod>(section === 'messages' ? 'week' : 'today');
  const query = useMemo(
    () =>
      ({
        operation: 'members',
        section,
        chatId: chat.chatId,
        generation: chat.generation,
        view,
        period,
      }) as const,
    [chat.chatId, chat.generation, view, period, section],
  );
  return { ...useReport(client, query, denied), period, setPeriod, section };
}
const ChartSection = memo(function ChartSection({
  data,
  refresh,
  period,
  setPeriod,
  section,
}: ReturnType<typeof useChartReport>) {
  const messages = section === 'messages';
  const reportCard = useReportHeight(data === undefined);
  return (
    <Paper
      component="section"
      variant="outlined"
      className="member-report-block"
      ref={reportCard}
      aria-busy={data === undefined}
      aria-label={messages ? 'Сообщения беседы' : 'Вступления и уходы'}
    >
      <Typography component="h3" variant="h6">
        {messages ? 'Сообщения беседы' : 'Вступления и уходы'}
      </Typography>
      <div className="member-toolbar">
        <PeriodButtons
          period={period}
          change={setPeriod}
          label={messages ? 'Период сообщений' : 'Период движения'}
        />
        <RefreshReport
          onClick={refresh}
          label={messages ? 'Обновить график сообщений' : 'Обновить график'}
        />
      </div>
      {!data || typeof data === 'string' ? (
        <p role="status">{data ?? 'Загружаем график…'}</p>
      ) : messages ? (
        <>
          <Typography variant="body2" color="text.secondary">
            Сообщения участников за {dateTime.formatRange(data.from, data.through)} UTC
          </Typography>
          <MessageCheckNotice report={data} />
          {data.messageTimeline ? (
            <Suspense fallback={<p role="status">Открываем график…</p>}>
              <MessageHistoryChart key={period} data={data} timeline={data.messageTimeline} />
            </Suspense>
          ) : (
            <p role="status">Данные графика пока недоступны.</p>
          )}
        </>
      ) : (
        <>
          <p className="member-period-note">{dateTime.formatRange(data.from, data.through)} UTC</p>
          <Movements data={data} />
          <p className="member-note">Наблюдение за составом с {fmt(data.starts.movements)}.</p>
          {data.earliestKnownMovement != null &&
            data.earliestKnownMovement < data.starts.movements && (
              <p className="member-note">
                До начала наблюдения известны отдельные события VK. Самое раннее сохранённое событие
                — {fmt(data.earliestKnownMovement)}.
              </p>
            )}
        </>
      )}
    </Paper>
  );
});
function useActivityReport({ client, chat, view, denied }: SectionProps) {
  const [period, setPeriod] = useState<CabinetPeriod>('today');
  const [page, setPage] = useState<MemberPage>({
    directory: { form: 'all', search: '' },
    sort: 'messages',
    direction: 'desc',
    limit: 10,
    offset: 0,
  });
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
  const scope = JSON.stringify([view, chat.chatId, chat.generation, period]);
  const { data, previous, refresh } = useReport(client, query, denied, scope);
  return {
    report: typeof data === 'object' ? data : previous,
    loading: data === undefined,
    error: typeof data === 'string' ? data : undefined,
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
  error,
  refresh,
  period,
  setPeriod,
  page,
  setPage,
  titleId,
  jump,
}: ReturnType<typeof useActivityReport> & { titleId: string; jump?: () => void }) {
  const snapshot = report ? { asOf: report.through } : {};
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
  function refreshTable() {
    setPage(({ sort, direction, limit, directory }) => ({
      sort,
      direction,
      limit,
      ...(directory && { directory }),
      offset: 0,
    }));
    refresh();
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
          {report?.forms ? 'Анкеты' : 'Активность участников'}
        </Typography>
        {report?.forms && (
          <Button size="small" onClick={jump}>
            Динамика беседы ↓
          </Button>
        )}
      </div>
      <MemberDirectory page={page} change={setPage} report={report} />
      <div className="member-toolbar">
        <PeriodButtons period={period} change={changePeriod} label="Период таблицы" />
        <RefreshReport onClick={refreshTable} label="Обновить таблицу" />
      </div>
      {report && (
        <>
          <p className="member-period-note">
            {!report.forms && <>Сообщения, обращения и токены {periodNames[period]} </>}
            <strong>{dateTime.formatRange(report.from, report.through)} UTC</strong>
          </p>
          <MessageCheckNotice report={report} />
        </>
      )}
      <Suspense fallback={<p role="status">Загружаем таблицу…</p>}>
        <MemberActivityTable
          data={report}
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

const sourceNames = {
  messages: 'сообщений',
  requests: 'обращений к боту',
  tokens: 'расхода токенов',
  movements: 'изменений состава',
} as const;
function memberSources(
  report: MemberReport | string | undefined,
  keys: (keyof typeof sourceNames)[],
): CoverageSource[] {
  if (!report || typeof report === 'string') return [];
  return keys.map((key) => ({
    name: sourceNames[key],
    from: report.from,
    through: report.through,
    coverage:
      key === 'messages'
        ? (report.messageTimeline?.total.coverage ?? report.coverage.messages)
        : report.coverage[key],
    // Отдельные восстановленные записи могут предшествовать непрерывному учёту.
    start:
      report.starts[key] === null ? null : Math.max(report.starts.movements, report.starts[key]),
  }));
}
function ParticipantReports(props: SectionProps) {
  const activityTitle = useId();
  const messages = useChartReport(props, 'messages');
  const movements = useChartReport(props, 'movements');
  const activity = useActivityReport(props);
  const missingTokens =
    activity.report?.members.some(
      (row) => missingTokenMeasurement(row.model) || missingTokenMeasurement(row.generator),
    ) ?? false;
  const session = useContext(CabinetSession);
  const selected = session?.member;
  const last = useRef<{ user: string; y: number; index: number } | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const dynamics = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (selected) {
      if (notice.current) notice.current.textContent = '';
      const index = activity.report?.members.findIndex((row) => row.user === selected) ?? -1;
      last.current = { user: selected, y: history.state?.memberScroll ?? window.scrollY, index };
      window.scrollTo?.(0, 0);
    } else if (last.current) {
      const { user, y, index } = last.current;
      last.current = null;
      const links = document.querySelectorAll<HTMLButtonElement>('.participant-link');
      const original = Array.from(links).find((link) => link.dataset.user === user);
      const nearest = links[Math.min(index, links.length - 1)];
      if (notice.current && index >= 0 && !original)
        notice.current.textContent = 'Список обновился. Участника больше нет на этой странице.';
      (original ?? nearest ?? document.getElementById(activityTitle))?.focus({
        preventScroll: true,
      });
      window.scrollTo?.(0, y);
    }
  }, [selected]);
  const table = (
    <ActivitySection
      {...activity}
      titleId={activityTitle}
      jump={() => {
        dynamics.current?.scrollIntoView({ block: 'start' });
        dynamics.current?.focus({ preventScroll: true });
      }}
    />
  );
  const directory = !!activity.report?.forms || !!session;
  return (
    <>
      {selected && (
        <MemberCard
          key={selected}
          client={props.client}
          chat={props.chat}
          view={props.view}
          user={selected}
          initialPeriod={activity.period}
          back={() => session.openMember?.()}
        />
      )}
      <div hidden={!!selected}>
        <p ref={notice} role="status" className="person-return" />
        {directory ? (
          table
        ) : (
          <div className="report-heading">
            <Button
              size="small"
              href={'#' + activityTitle}
              onClick={(event) => {
                event.preventDefault();
                const heading = document.getElementById(activityTitle);
                heading?.scrollIntoView({ block: 'start' });
                heading?.focus({ preventScroll: true });
              }}
            >
              К таблице участников ↓
            </Button>
          </div>
        )}
        <div ref={dynamics} tabIndex={-1}>
          <CoverageNotice
            sources={[
              ...memberSources(messages.data, ['messages']),
              ...memberSources(activity.report, ['messages', 'requests', 'tokens']),
              ...memberSources(movements.data, ['movements']),
            ]}
            missingTokens={missingTokens}
          />
          <ChartSection {...messages} />
          <ChartSection {...movements} />
        </div>
        {!directory && table}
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
        <MemberAccess {...props} deny={deny}>
          <ParticipantReports {...props} denied={deny} />
        </MemberAccess>
      )}
    </section>
  );
}
