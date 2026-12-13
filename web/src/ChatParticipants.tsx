import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import { ChatReports } from './ChatReports';
import type { LocalRoute } from './shared/local-route';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { PeriodButtons, RefreshReport, ReportDisclosure } from './ReportControls';
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { LiveChanges } from './shared/live/LiveChanges';
import { LiveStatus } from './shared/live/LiveStatus';
import { useCabinetWatch } from './shared/live/useCabinetWatch';
import { useLiveRead } from './shared/live/useLiveRead';
import { useLiveStamp } from './shared/live/LiveChanges';
import { CabinetError, type CabinetClient, type Screen } from './shared/api';
import type {
  MemberChatList,
  MemberReport,
  MemberQuery,
  MemberPage,
  MemberSort,
} from '../../src/contracts/cabinet-participants';
import type { CabinetTarget } from '../../src/contracts/cabinet-bot';
import type { CabinetPeriod } from '../../src/contracts/cabinet-reports';
import type { ChatId } from '../../src/contracts/identifiers';
import { MemberMovementChart } from './MemberMovementChart';
import { LiveValue } from './shared/ui/LiveValue';
import {
  CoverageNotice,
  missingTokenMeasurement,
  type CoverageSource,
} from './shared/ui/CoverageNotice';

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

type ReportProps = { client: CabinetClient; chat: CabinetTarget; view: 'local' | 'owner' };
type SectionProps = ReportProps & { denied: (message: string) => void };
type ReportQuery = Extract<MemberQuery, { operation: 'members' }>;
const periodNames = {
  today: 'сегодня',
  week: 'за эту неделю',
  month: 'за этот месяц',
  year: 'за этот год',
} as const;

function useReport(
  client: CabinetClient,
  query: ReportQuery,
  denied: SectionProps['denied'],
  scope?: string,
) {
  const [revision, setRevision] = useState(0);
  const stamp = useLiveStamp(
    query.section === 'messages'
      ? 'messages'
      : query.section === 'movements'
        ? 'movements'
        : 'participants',
  );
  const read = useLiveRead(
    query,
    stamp === undefined ? undefined : stamp + '/' + revision,
    (background, signal) => {
      if (background && query.section === 'activity' && query.asOf !== undefined) {
        const latest = { ...query };
        delete latest.asOf;
        return client.detail<MemberReport>(latest, signal);
      }
      return client.detail<MemberReport>(query, signal);
    },
    scope,
  );
  const error = read?.error;
  useEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'stale_request', 'unauthorized', 'sign_in_required'].includes(error.reason)
    )
      denied(error.message);
  }, [error, denied]);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  return { data: read?.data ?? error?.message, previous: read?.previous, refresh };
}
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
}: ReturnType<typeof useActivityReport> & { titleId: string }) {
  const snapshot = report ? { asOf: report.through } : {};
  function changePeriod(p: CabinetPeriod) {
    if (period === p) return;
    setPeriod(p);
    setPage(({ sort, direction, limit }) => ({ sort, direction, limit, offset: 0 }));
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
    setPage(({ sort, direction, limit }) => ({ sort, direction, limit, offset: 0 }));
    refresh();
  }
  return (
    <Paper
      component="section"
      variant="outlined"
      className="member-report-block"
      aria-labelledby={titleId}
    >
      <Typography component="h3" variant="h6" id={titleId} tabIndex={-1}>
        Активность участников
      </Typography>
      <div className="member-toolbar">
        <PeriodButtons period={period} change={changePeriod} label="Период таблицы" />
        <RefreshReport onClick={refreshTable} label="Обновить таблицу" />
      </div>
      {report && (
        <>
          <p className="member-period-note">
            Сообщения, обращения и токены {periodNames[period]}{' '}
            <strong>{dateTime.formatRange(report.from, report.through)} UTC</strong>
          </p>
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
  return (
    <>
      <div className="report-heading">
        <Typography component="h2" variant="h5">
          Участники
        </Typography>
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
      <ActivitySection {...activity} titleId={activityTitle} />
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
        <ParticipantReports {...props} denied={deny} />
      )}
    </section>
  );
}
const roleNames = { creator: 'Создатель беседы', admin: 'Администратор бота' };
export function LocalChats({
  client,
  access,
  route,
  navigate,
}: {
  client: CabinetClient;
  access?: (screen: Screen) => void;
  route?: LocalRoute | undefined;
  navigate?: (next?: LocalRoute, replace?: boolean) => void;
}) {
  const [picked, setSelected] = useState<MemberChatList['chats'][number]>();
  const [tab, setTab] = useState<LocalRoute['section']>('members');
  const [period, setPeriod] = useState<CabinetPeriod>('today');
  const selected = navigate ? route : picked;
  const section = route?.section ?? tab;
  const [notice, setNotice] = useState('');
  const [cursors, setCursors] = useState<ChatId[]>([]);
  const after = cursors.at(-1);
  const [reload, setReload] = useState(0);
  const [rightsRevision, resetRights] = useState(0);
  function denied(e: CabinetError) {
    if (e.reason === 'sign_in_required') access?.(client.mini ? 'reopen' : 'signin');
    else {
      setSelected(undefined);
      navigate?.(undefined, true);
      setNotice('Доступ к этой беседе закрыт.');
      resetRights((n) => n + 1);
    }
  }
  const watch = useCabinetWatch(client, 'local', selected, denied);
  const listStamp =
    watch.changes === null
      ? undefined
      : ((selected ? watch.changes.settings : watch.changes.list) ?? '') + '/' + reload;
  const read = useLiveRead(
    'local-chats/' + rightsRevision + '/' + (after ?? ''),
    listStamp,
    (_, signal) =>
      client.detail<MemberChatList>({ operation: 'member_chats', ...(after && { after }) }, signal),
  );
  const data = read?.data ?? read?.error?.message;
  const known =
    read?.data?.chats.find(
      (row) => row.chatId === selected?.chatId && row.generation === selected?.generation,
    ) ??
    (picked?.chatId === selected?.chatId && picked?.generation === selected?.generation
      ? picked
      : undefined);
  const targetKey = selected ? selected.chatId + '/' + selected.generation : '';
  const address = useLiveRead(
    'local-card/' + targetKey + '/' + Boolean(known),
    watch.changes?.settings,
    async (_, signal) =>
      selected && !known
        ? (
            await client.detail<{ chat: MemberChatList['chats'][number] }>(
              {
                operation: 'local_chat',
                chatId: selected.chatId,
                generation: selected.generation,
              },
              signal,
            )
          ).chat
        : undefined,
  );
  const current = known ?? address?.data;
  function back() {
    setSelected(undefined);
    navigate?.(undefined, true);
    setNotice('');
    setReload((n) => n + 1);
  }
  const title = useRef<HTMLHeadingElement>(null);
  const openedId = useRef<ChatId | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (selected) return;
    if (openedId.current && data && typeof data !== 'string') {
      const button = [...(list.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (node) => node.value === openedId.current,
      );
      button?.focus();
      if (button) openedId.current = null;
    }
  }, [selected, data]);
  useLayoutEffect(() => {
    if (current) title.current?.focus();
  }, [targetKey, current?.chatId]);
  if (selected && !current)
    return (
      <Paper component="section" className="content-card">
        <Button onClick={back}>К списку моих бесед</Button>
        <Alert severity={address?.error ? 'warning' : 'info'}>
          {address?.error?.message ?? 'Открываем беседу…'}
        </Alert>
      </Paper>
    );
  if (selected && current)
    return (
      <LiveChanges.Provider value={watch.changes}>
        <section className="workspace local-participant-panel" aria-labelledby="local-chat-title">
          <Button size="small" onClick={back}>
            К списку моих бесед
          </Button>
          <div className="local-title">
            <Typography component="h1" variant="h4" ref={title} tabIndex={-1} id="local-chat-title">
              {current.title ?? current.chatId}
            </Typography>
            <Chip size="small" variant="outlined" color="primary" label={roleNames[current.role]} />
          </div>
          <LiveStatus status={watch.status} />
          <Tabs
            aria-label="Раздел беседы"
            value={section}
            variant="scrollable"
            scrollButtons="auto"
            allowScrollButtonsMobile
            onChange={(_, value: LocalRoute['section']) => {
              setTab(value);
              navigate?.(
                { chatId: selected.chatId, generation: selected.generation, section: value },
                true,
              );
            }}
          >
            {(
              [
                ['members', 'Участники'],
                ['activity', 'Активность'],
                ['tokens', 'Расход токенов'],
              ] as const
            ).map(([id, label]) => (
              <Tab
                key={id}
                id={'local-tab-' + id}
                aria-controls="local-tab-panel"
                value={id}
                label={label}
              />
            ))}
          </Tabs>
          <div role="tabpanel" id="local-tab-panel" aria-labelledby={'local-tab-' + section}>
            {section === 'members' ? (
              <ChatParticipants key={targetKey} client={client} chat={selected} view="local" />
            ) : (
              <ChatReports
                view="local"
                onDenied={denied}
                chat={selected}
                client={client}
                kind={section}
                period={period}
                setPeriod={setPeriod}
              />
            )}
          </div>
        </section>
      </LiveChanges.Provider>
    );
  return (
    <section className="workspace local-list" aria-labelledby="local-list-title">
      {notice && <Alert severity="warning">{notice}</Alert>}
      <div className="workspace-heading">
        <div>
          <Typography component="h1" variant="h4" id="local-list-title">
            Мои беседы
          </Typography>
          <LiveStatus status={watch.status} />
        </div>
        <Button variant="outlined" onClick={() => setReload((n) => n + 1)}>
          Обновить
        </Button>
      </div>
      {!data || typeof data === 'string' ? (
        <Alert severity={typeof data === 'string' ? 'warning' : 'info'} role="status">
          {data ?? 'Загружаем беседы…'}
        </Alert>
      ) : (
        <>
          {data.chats.length ? (
            <Paper variant="outlined" className="local-list-surface">
              <List ref={list} disablePadding aria-label="Доступные беседы">
                {data.chats.map((c) => (
                  <li key={c.chatId + '/' + c.generation}>
                    <ListItemButton
                      component="button"
                      value={c.chatId}
                      className="local-group"
                      aria-label={c.title ?? c.chatId}
                      aria-describedby={'role-' + c.chatId}
                      onClick={() => {
                        openedId.current = c.chatId;
                        setNotice('');
                        setTab('members');
                        setPeriod('today');
                        setSelected(c);
                        navigate?.({
                          chatId: c.chatId,
                          generation: c.generation,
                          section: 'members',
                        });
                      }}
                    >
                      <span className="chat-row-identity">
                        <Typography variant="subtitle1" component="strong" sx={{ fontWeight: 600 }}>
                          {c.title ?? c.chatId}
                        </Typography>
                        <Typography
                          variant="body2"
                          component="span"
                          color="text.secondary"
                          id={'role-' + c.chatId}
                        >
                          {roleNames[c.role]}
                          {c.todayMessages !== undefined && (
                            <>
                              {' '}
                              · Сообщений в журнале сегодня (UTC){' '}
                              <b>
                                <LiveValue>{c.todayMessages.toLocaleString('ru-RU')}</LiveValue>
                              </b>
                            </>
                          )}
                        </Typography>
                      </span>
                      <span className="open-arrow" aria-hidden="true">
                        ›
                      </span>
                    </ListItemButton>
                  </li>
                ))}
              </List>
            </Paper>
          ) : (
            <Alert role="status" severity="info">
              Нет бесед с действующими локальными правами.
            </Alert>
          )}
          <div className="local-pager">
            {after && (
              <Button variant="outlined" onClick={() => setCursors((c) => c.slice(0, -1))}>
                Назад
              </Button>
            )}
            {data.next && (
              <Button variant="outlined" onClick={() => setCursors((c) => [...c, data.next!])}>
                Следующая страница
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
