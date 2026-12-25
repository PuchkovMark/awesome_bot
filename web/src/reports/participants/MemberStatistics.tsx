import { lazy, Suspense, type ReactNode } from 'react';
import { mediaLabels } from '../../shared/media-labels';
import type { MemberCardData } from '../../../../src/contracts/cabinet-participants';
import { ReportDisclosure } from '../ReportControls';
import { LiveValue } from '../../shared/ui/LiveValue';
import { titles } from '../tokens/TokenPurposes';
import { Tokens } from './MemberTokens';
const MessageHistoryChart = lazy(() => import('./MessageHistoryChart'));
const dates = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});
const format = (at: number) => dates.format(at) + ' UTC';
const actions: Record<string, string> = {
  ...mediaLabels,
  main: 'Основная модель',
  code: 'Выполнение кода',
  helper: 'Помощник',
  media: 'Вложения',
  steps: 'Шаги',
  attempts: 'Попытки',
  tools: 'Вызовы инструментов',
  errors: 'Ошибки',
  branches_started: 'Подзадачи начаты',
  branches_finished: 'Подзадачи завершены',
  poll: 'Общие опросы',
  reminder: 'Общие напоминания',
  created: 'Создано',
  quota_denied: 'Отказы по квоте',
  queue_full: 'Очередь заполнена',
  flood_denied: 'Слишком частые обращения',
  expired: 'Истекло время ожидания',
  interrupted: 'Прервано',
  partial: 'Частичная доставка',
  unknown_delivery: 'Доставка не подтверждена',
  delivery_failed: 'Ошибка доставки',
  participant_list: 'Список участников',
  participant_profile: 'Профиль участника',
  web_search: 'Поиск в интернете',
  image_generation: 'Генерация изображения',
  history_search: 'Поиск в истории',
  calculation: 'Вычисление',
};
const movements = {
  joined: 'Вступление',
  left: 'Выход',
  removed: 'Исключение',
  absent: 'Отсутствует при сверке',
};
const omitted = new Set([
  'requests',
  'image_requests',
  'web_requests',
  'drawing',
  'edit',
  'input_tokens',
  'output_tokens',
  'unknown_input',
  'unknown_output',
  'wait_ms',
  'process_ms',
  'wait_count',
  'process_count',
]);
function RequestDetails({ data }: { data: MemberCardData }) {
  const { stats, from } = data;
  const counters = new Map(
    stats.actions.filter((a) => a.outcome === 'count').map((a) => [a.operation, a.amount]),
  );
  function average(key: string) {
    const n = counters.get(key + '_count');
    const sum = counters.get(key + '_ms');
    if (!n || sum === undefined) return 'Нет замеров';
    return Math.round(sum / n).toLocaleString('ru-RU') + ' мс · замеров ' + n;
  }
  return (
    <ReportDisclosure title="Обращения, действия и время ответа">
      {stats.startedAt > from && (
        <p className="member-note">
          Подробный учёт с {format(stats.startedAt)}. За более раннее время сведения неполные.
        </p>
      )}
      <dl className="person-facts">
        <div>
          <dt>Среднее ожидание</dt>
          <dd>{average('wait')}</dd>
        </div>
        <div>
          <dt>Средняя обработка</dt>
          <dd>{average('process')}</dd>
        </div>
        <div>
          <dt>Запросы на рисунки</dt>
          <dd>
            <LiveValue>{stats.orderKinds.image}</LiveValue>
          </dd>
        </div>
        <div>
          <dt>Запросы с поиском</dt>
          <dd>
            <LiveValue>{stats.orderKinds.web}</LiveValue>
          </dd>
        </div>
        <div>
          <dt>Рисунок и поиск вместе</dt>
          <dd>
            <LiveValue>{stats.orderKinds.both}</LiveValue>
          </dd>
        </div>
        {stats.actions
          .filter((a) => !omitted.has(a.operation))
          .map(({ operation, amount, outcome }) => (
            <div key={operation + '/' + outcome}>
              <dt>
                {operation
                  .split('.')
                  .map((key) => actions[key] ?? key)
                  .join(' · ')}
                {outcome !== 'count' && ' · ' + (actions[outcome] ?? outcome)}
              </dt>
              <dd>
                <LiveValue>{amount.toLocaleString('ru-RU')}</LiveValue>
              </dd>
            </div>
          ))}
      </dl>
    </ReportDisclosure>
  );
}
function TokenDetails({ data }: { data: MemberCardData }) {
  const { activity, stats } = data;
  return (
    <ReportDisclosure title="Работа Пенька и расход токенов">
      <dl className="person-facts">
        {(
          [
            ['Все модели', activity.model],
            ['Генератор изображений', activity.generator],
          ] as const
        ).map(([label, amount]) => (
          <div key={label}>
            <dt>
              {label}
              {amount && ' · вызовов ' + amount.attempts}
            </dt>
            <dd>
              <Tokens amount={amount} />
            </dd>
          </div>
        ))}
        {stats.tokens.map((t) => (
          <div key={t.purpose + '/' + t.media}>
            <dt>
              {titles[t.purpose as keyof typeof titles] ?? t.purpose}
              {['', ' · рисунки', ' · поиск', ' · рисунки и поиск'][t.media]}
              <small>
                Вызовов {t.attempts} · ошибок {t.errors} · повторов {t.retries}
              </small>
            </dt>
            <dd>
              <Tokens amount={t} />
            </dd>
          </div>
        ))}
      </dl>
    </ReportDisclosure>
  );
}
export function MemberStatistics({
  data,
  children,
}: {
  data: MemberCardData;
  children?: ReactNode;
}) {
  const { activity, stats, period, from, through, coverage } = data;
  const { timeline, lastMessage } = stats;
  const granularity = period === 'today' ? 'hour' : period === 'year' ? 'month' : 'day';
  const gaps = (
    [
      ['Сообщения', timeline.total.coverage],
      ['Обращения', coverage.requests],
      ['Токены', coverage.tokens],
      ['Состав', coverage.movements],
    ] as const
  ).filter(([, c]) => c !== 'complete');
  return (
    <>
      <p className="member-period-note">{dates.formatRange(from, through)} UTC</p>
      <dl className="person-totals">
        <div>
          <dt>Сообщения</dt>
          <dd>
            <LiveValue>{activity.messages?.toLocaleString('ru-RU') ?? 'Нет данных'}</LiveValue>
          </dd>
        </div>
        <div>
          <dt>Обращения</dt>
          <dd>
            <LiveValue>{activity.requests?.toLocaleString('ru-RU') ?? 'Нет данных'}</LiveValue>
          </dd>
        </div>
        <div>
          <dt>Рисунки</dt>
          <dd>
            <LiveValue>{data.gallery.count.toLocaleString('ru-RU')}</LiveValue>
          </dd>
        </div>
      </dl>
      <p className="member-note">
        Последнее известное сообщение за всё время ·{' '}
        {lastMessage === null ? 'нет данных' : format(lastMessage)}
      </p>
      {gaps.length > 0 && (
        <p className="member-note">
          {gaps
            .map(([label, c]) => label + ' — ' + (c === 'none' ? 'нет данных' : 'неполные данные'))
            .join('. ')}
          .
        </p>
      )}
      <Suspense fallback={<p role="status">Загружаем график…</p>}>
        <MessageHistoryChart
          hideTotal
          title="Сообщения участника"
          data={{ period, from, granularity }}
          timeline={timeline}
        />
      </Suspense>
      {children}
      <ReportDisclosure title="Вступления и уходы">
        {!stats.movements.length ? (
          <p>За период нет известных изменений.</p>
        ) : (
          <ul>
            {stats.movements.map((m, i) => (
              <li key={i}>
                {movements[m.change]} ·{' '}
                {m.exact
                  ? format(m.latest)
                  : 'между ' + format(m.earliest) + ' и ' + format(m.latest)}
              </li>
            ))}
          </ul>
        )}
        {stats.changes > stats.movements.length && (
          <p>
            Показаны последние {stats.movements.length} из {stats.changes} событий.
          </p>
        )}
      </ReportDisclosure>
      <RequestDetails data={data} />
      <TokenDetails data={data} />
    </>
  );
}
