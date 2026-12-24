import { lazy, memo, Suspense, useMemo } from 'react';
import { Paper, Typography } from '@mui/material';
import type { MemberReport } from '../../../src/contracts/cabinet-participants';
import { useChoice } from '../app/cabinet-selection';
import { LiveValue, LiveValuePeriod } from '../shared/ui/LiveValue';
import { CoverageNotice } from '../shared/ui/CoverageNotice';
import { MemberMovementChart } from './participants/MemberMovementChart';
import { useReport } from './participants/useReport';
import {
  dateTime,
  fmt,
  memberSources,
  MessageCheckNotice,
  type SectionProps,
} from './participants/MemberCoverage';
import { PeriodButtons, RefreshReport, ReportDisclosure, ReportUpdate } from './ReportControls';
const MessageHistoryChart = lazy(() => import('./participants/MessageHistoryChart'));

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
      <MemberMovementChart data={data} />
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

function useChartReport(
  { client, chat, view, denied }: SectionProps,
  section: 'messages' | 'movements',
) {
  const [period, setPeriod] = useChoice(section, section === 'messages' ? 'week' : 'today');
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
  data: latest,
  previous,
  error,
  refreshing,
  refresh,
  period,
  setPeriod,
  section,
}: ReturnType<typeof useChartReport>) {
  const messages = section === 'messages';
  const data = latest ?? previous;
  const loading = !latest && !error;

  return (
    <Paper
      component="section"
      variant="outlined"
      className="member-report-block"
      aria-busy={loading || refreshing}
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
      <ReportUpdate
        pending={loading || !!refreshing}
        error={error}
        previous={!!data}
        retry={refresh}
      />
      {!data ? (
        <div className="chart-placeholder" />
      ) : (
        <LiveValuePeriod value={data.period}>
          <CoverageNotice sources={memberSources(data, [section])} />
          {messages ? (
            <>
              <Typography variant="body2" color="text.secondary">
                Сообщения участников за {dateTime.formatRange(data.from, data.through)} UTC
              </Typography>
              <MessageCheckNotice report={data} />
              {data.messageTimeline ? (
                <Suspense fallback={<p role="status">Открываем график…</p>}>
                  <MessageHistoryChart data={data} timeline={data.messageTimeline} />
                </Suspense>
              ) : (
                <p role="status">Данные графика пока недоступны.</p>
              )}
            </>
          ) : (
            <>
              <p className="member-period-note">
                {dateTime.formatRange(data.from, data.through)} UTC
              </p>
              <Movements data={data} />
              <p className="member-note">Наблюдение за составом с {fmt(data.starts.movements)}.</p>
              {data.earliestKnownMovement != null &&
                data.earliestKnownMovement < data.starts.movements && (
                  <p className="member-note">
                    До начала наблюдения известны отдельные события VK. Самое раннее сохранённое
                    событие — {fmt(data.earliestKnownMovement)}.
                  </p>
                )}
            </>
          )}
        </LiveValuePeriod>
      )}
    </Paper>
  );
});

export function ConversationActivity(props: SectionProps) {
  const [destination] = useChoice('destination', null);
  const messages = useChartReport(props, 'messages');
  const movements = useChartReport(props, 'movements');
  const first = destination === 'movements' ? movements : messages;
  const second = destination === 'movements' ? messages : movements;
  return (
    <section className="participant-report" aria-label="Сообщения и состав">
      <ChartSection {...first} />
      <ChartSection {...second} />
    </section>
  );
}
