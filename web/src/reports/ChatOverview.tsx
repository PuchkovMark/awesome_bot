import './chat-overview.css';
import { LiveChanges } from '../shared/live/LiveChanges';
import { RefreshButton } from '../shared/ui/RefreshButton';
import { SectionAction } from '../app/CabinetNavigation';
import {
  memo,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react';
import { Alert, Button, ButtonBase, Paper, Skeleton, Typography } from '@mui/material';
import { CabinetSelection, firstPage, useChoice } from '../app/cabinet-selection';
import { CabinetError } from '../shared/api';
import { LiveValue, LiveValuePeriod } from '../shared/ui/LiveValue';
import { CoverageNotice } from '../shared/ui/CoverageNotice';
import {
  dateTime,
  fmt,
  memberSources,
  MessageCheckNotice,
  type SectionProps,
} from './participants/MemberCoverage';
import { useReport } from './participants/useReport';
import { useBotReport } from './ChatReports';
import { count } from './reportValues';
import { PeriodButtons } from './ReportControls';

type Range = { from: number; through: number };
function dates(data?: Range) {
  return data ? dateTime.formatRange(data.from, data.through) + ' UTC' : undefined;
}

function Metric({
  label,
  value,
  open,
  loading,
  exception = false,
}: {
  label: string;
  value: number | string | null | undefined;
  open: () => void;
  loading: boolean;
  exception?: boolean;
}) {
  return (
    <ButtonBase
      className={'overview-metric' + (exception ? ' is-exception' : '')}
      disabled={loading}
      onClick={open}
    >
      <span>{label}</span>
      <strong>
        {loading ? (
          <Skeleton width="3rem" animation={false} />
        ) : value == null ? (
          <small>Нет данных</small>
        ) : (
          <LiveValue>{count(value)}</LiveValue>
        )}
      </strong>
      <span aria-hidden="true" className="overview-more">
        ›
      </span>
    </ButtonBase>
  );
}

function Failure({
  name,
  previous,
  retry,
}: {
  name: string;
  previous: boolean;
  retry: () => void;
}) {
  return (
    <Alert severity="warning" role="status" action={<Button onClick={retry}>Повторить</Button>}>
      Не удалось {previous ? 'обновить' : 'загрузить'} {name}.
      {previous && ' Показаны прежние данные.'}
    </Alert>
  );
}

const Roster = memo(function Roster({ client, chat, view, denied }: SectionProps) {
  const selection = useContext(CabinetSelection);
  const query = useMemo(
    () =>
      ({
        operation: 'members',
        section: 'activity',
        chatId: chat.chatId,
        generation: chat.generation,
        view,
        period: 'today',
        ...firstPage(),
      }) as const,
    [chat.chatId, chat.generation, view],
  );
  const { data, error, refresh, refreshing } = useReport(client, query, denied);
  const loading = !data && !error;
  const forms = data?.forms;
  return (
    <Paper
      className="overview-roster"
      component="section"
      variant="outlined"
      aria-busy={loading || !!refreshing}
    >
      <div className="overview-toolbar">
        <Typography component="h2" variant="h6">
          Состав сейчас
        </Typography>
        <span role="status">
          {loading
            ? 'Загружаем состав…'
            : refreshing
              ? 'Обновляем состав…'
              : data?.snapshotAt != null
                ? 'Сверка · ' + fmt(data.snapshotAt)
                : 'Дата сверки неизвестна'}
        </span>
      </div>
      {error && <Failure name="состав" previous={!!data} retry={refresh} />}
      {data && !data.rosterComplete && <p>Состав уточняется. Показаны известные участники.</p>}
      <div className="overview-metrics">
        <Metric
          label="Участники"
          value={data?.people}
          loading={loading}
          open={() => selection?.open('members', { page: firstPage() })}
        />
        {(
          [
            ['filled', 'Заполнили'],
            ['empty', 'Без анкеты'],
            ['unknown', 'Нет данных'],
          ] as const
        ).map(([form, label]) => (
          <Metric
            key={form}
            label={label}
            value={forms?.[form]}
            loading={loading}
            open={() => selection?.open('members', { page: firstPage(form) })}
          />
        ))}
      </div>
    </Paper>
  );
});

const dayMs = 86400000;
function useSameDay(
  messages: Range | undefined,
  bot: Range | undefined,
  refreshMessages: () => void,
  refreshBot: () => void,
) {
  const reread = useEffectEvent(() => {
    refreshMessages();
    refreshBot();
  });
  const [left, right] = [messages, bot].map((data) => data && Math.floor(data.through / dayMs));
  const tried = useRef<string>(undefined);
  useEffect(() => {
    if (left === undefined || right === undefined || left === right) return;
    const pair = left + '/' + right;
    if (tried.current === pair) return;
    tried.current = pair;
    if (left < right) refreshMessages();
    else refreshBot();
  }, [left, right, refreshMessages, refreshBot]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      timer = setTimeout(
        () => {
          reread();
          schedule();
        },
        dayMs - (Date.now() % dayMs) + 100,
      );
    }
    schedule();
    return () => clearTimeout(timer);
  }, []);
}

export function ChatOverview(props: SectionProps) {
  const { client, view, chat, denied } = props;
  const selection = useContext(CabinetSelection);
  const refresh = useContext(LiveChanges)?.refreshOverview;
  const [period, change] = useChoice('overview', 'today');
  const query = useMemo(
    () =>
      ({
        operation: 'members',
        section: 'messages',
        chatId: chat.chatId,
        generation: chat.generation,
        period,
        view,
      }) as const,
    [chat.chatId, chat.generation, period, view],
  );
  const messages = useReport(client, query, denied);
  const { read, retry } = useBotReport(client, chat, view, 'activity', period);
  const close = useEffectEvent(denied);
  const error = read?.error;
  useLayoutEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'stale_request', 'sign_in_required'].includes(error.reason)
    )
      close(error);
  }, [error]);
  const bot = read?.data?.section === 'activity' ? read.data.report : undefined;
  const human = messages.data;
  useSameDay(human, bot, messages.refresh, retry);
  const humanDates = dates(human);
  const botDates = dates(bot);
  const same = humanDates === botDates;
  const activity = bot?.total;
  const loadingMessages = !human && !messages.error;
  const loadingBot = !bot && !error;
  const pending = loadingBot || loadingMessages || !!read?.refreshing || !!messages.refreshing;
  function conversation(destination: 'messages' | 'movements') {
    selection?.open('conversation', { messages: period, movements: period, destination });
  }
  function work(metric: 'requests' | 'quota' | 'delivered') {
    selection?.open('activity', {
      report: period,
      metric: metric === 'delivered' ? 'requests' : metric,
      destination: metric === 'delivered' ? 'delivered' : null,
    });
  }
  return (
    <div className="chat-overview">
      {refresh && (
        <SectionAction>
          <RefreshButton label="Обновить показатели" onClick={refresh} />
        </SectionAction>
      )}
      <section aria-label="Показатели за период" aria-busy={pending}>
        <div className="overview-toolbar">
          <PeriodButtons label="Период обзора" period={period} change={change} />
          <div className="overview-dates">
            {same ? (
              humanDates
            ) : (
              <>
                {humanDates && <span>Сообщения · {humanDates}</span>}
                {botDates && <span>Работа Пенька · {botDates}</span>}
              </>
            )}
            {pending && <span role="status">Обновляем показатели…</span>}
          </div>
        </div>
        {messages.error && <Failure name="сообщения" previous={!!human} retry={messages.refresh} />}
        {error && <Failure name="работу Пенька" previous={!!bot} retry={retry} />}
        <CoverageNotice
          sources={[
            ...memberSources(human, ['messages']),
            ...(bot
              ? [
                  {
                    name: 'обращений к Пеньку',
                    from: bot.from,
                    through: bot.through,
                    start: bot.startedAt,
                  },
                ]
              : []),
          ]}
        />
        {human && <MessageCheckNotice report={human} />}
        <LiveValuePeriod value={period}>
          <div className="overview-metrics">
            <Metric
              label="Сообщения людей"
              loading={loadingMessages}
              value={human?.messageTimeline?.total.count}
              open={() => conversation('messages')}
            />
            <Metric
              label="Обращения к боту"
              loading={loadingBot}
              value={activity?.requests}
              open={() => work('requests')}
            />
            <Metric
              label="Доставлено"
              loading={loadingBot}
              value={activity?.delivered}
              open={() => work('delivered')}
            />
            <Metric
              label="Отказ по квоте"
              loading={loadingBot}
              value={activity?.quota}
              exception={!!activity && Number(activity.quota) > 0}
              open={() => work('quota')}
            />
          </div>
        </LiveValuePeriod>
        <div className="overview-links">
          <Button onClick={() => conversation('movements')}>Вступления и уходы</Button>
          <Button onClick={() => selection?.open('tokens', { report: period })}>
            Расход токенов
          </Button>
        </div>
      </section>
      <Roster {...props} />
    </div>
  );
}
