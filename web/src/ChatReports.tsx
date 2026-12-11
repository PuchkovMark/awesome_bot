import { useEffect, useState } from 'react';
import type { CabinetChat } from '../../src/contracts/cabinet-bot';
import {
  cabinetPeriods,
  type CabinetPeriod,
  type CabinetReport,
  type TokenAmounts,
  type SplitAmounts,
} from '../../src/contracts/cabinet-reports';
import type { CabinetClient } from './api';
import { mediaLabels } from './media-labels';

const periods = { today: 'Сегодня', week: 'Неделя', month: 'Месяц', year: 'Год' };
const format = new Intl.NumberFormat('ru');
const count = (value: string | number) =>
  format.format(typeof value === 'number' ? value : BigInt(value));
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
function HistoryChart({ data, measure }: { data: CabinetReport; measure: Measure }) {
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
    <figure className="usage-chart">
      <figcaption>
        {active && (
          <>
            <span>{label(active.at)} UTC</span>{' '}
            <strong>{active[measure] === null ? 'Нет данных' : count(active[measure]!)}</strong>
            {measure === 'tokens' && active.incomplete && ' · неполные данные'}
          </>
        )}
      </figcaption>
      <div className="chart-bars" role="group" aria-label={measures[measure]}>
        {rows.map((p, i) => {
          const value = p[measure];
          return (
            <button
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
            </button>
          );
        })}
      </div>
      {rows.length > 0 && (
        <div className="chart-axis">
          <span>{label(rows[0]!.at)}</span>
          <span>{label(rows[rows.length - 1]!.at)}</span>
        </div>
      )}
    </figure>
  );
}
function TokenCells({ value }: { value: TokenAmounts }) {
  const cell = (n: string, missing: string) => (
    <td>
      {count(n)}
      {missing !== '0' && <small>Неполно · неизвестно {count(missing)}</small>}
    </td>
  );
  return (
    <>
      {cell(value.input, value.unknownInput)}
      {cell(value.output, value.unknownOutput)}
    </>
  );
}
function SplitTokens({ data }: { data: CabinetReport }) {
  const split = data.split;
  const cell = (t: SplitAmounts, key: 'input' | 'output') => {
    const missing = key === 'input' ? t.unknownInput : t.unknownOutput;
    if (missing !== '0' && missing === t.attempts) return <td>Нет данных</td>;
    return (
      <td>
        {count(t[key])}
        {missing !== '0' && <small>Неполно · неизвестно {count(missing)}</small>}
      </td>
    );
  };
  return (
    <>
      <h3>Картинки и веб-поиск</h3>
      <p>{boundary(split.startedAt, data.from, data.through)}</p>
      {startCovered(split.startedAt, data.through) && (
        <>
          <table className="report-table">
            <thead>
              <tr>
                <th>Попытки модели</th>
                <th>Вход</th>
                <th>Выход</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ['Только картинки', split.image],
                  ['Только веб-поиск', split.web],
                  ['Картинки и веб-поиск', split.both],
                ] as const
              ).map(([name, v]) => (
                <tr key={name}>
                  <th>{name}</th>
                  {cell(v, 'input')}
                  {cell(v, 'output')}
                </tr>
              ))}
            </tbody>
          </table>
          <h3>Внешний генератор изображений</h3>
          <table className="report-table">
            <thead>
              <tr>
                <th>Источник расхода</th>
                <th>Вход</th>
                <th>Выход</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>Генератор · отдельно от модели</th>
                {cell(split.generator, 'input')}
                {cell(split.generator, 'output')}
              </tr>
            </tbody>
          </table>
        </>
      )}
    </>
  );
}
function TokenTable({ data }: { data: CabinetReport }) {
  const t = data.total!;
  return (
    <>
      <h3>Подтверждённый расход</h3>
      <table className="report-table">
        <thead>
          <tr>
            <th>Работа</th>
            <th>Вход</th>
            <th>Выход</th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['Все попытки', t.tokens],
              ['Основная модель', t.main.tokens],
              ['Субагенты', t.subagents.tokens],
              ['Из них на фоновую работу', t.background],
              ['Самостоятельные реплики', t.initiative],
            ] as const
          ).map(([name, v]) => (
            <tr key={name}>
              <th>{name}</th>
              <TokenCells value={v} />
            </tr>
          ))}
        </tbody>
      </table>
      <p>Полностью доставленные самостоятельные реплики · {count(t.initiativeDelivered)}</p>
      <SplitTokens data={data} />
    </>
  );
}
function ActivityTable({ data }: { data: CabinetReport }) {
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
          <div key={label}>
            <span>{label}</span>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <p>
        {boundary(data.requestsStartedAt, data.from, data.through) &&
          'Картинки и веб-поиск · ' + boundary(data.requestsStartedAt, data.from, data.through)}
      </p>
      <h3>Исходы обращений</h3>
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
            <dd>{count(v)}</dd>
          </div>
        ))}
      </dl>
      <h3>Работа модели</h3>
      <div className="table-scroll">
        <table className="report-table">
          <thead>
            <tr>
              {['Исполнитель', 'Шаги', 'Вызовы', 'Ошибки', 'Инструменты'].map((v) => (
                <th key={v}>{v}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(
              [
                ['Основная модель', t.main],
                ['Субагенты', t.subagents],
              ] as const
            ).map(([name, m]) => (
              <tr key={name}>
                <th>{name}</th>
                {[m.steps, m.attempts, m.errors, m.tools].map((v, i) => (
                  <td key={i}>{count(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Подзадачи · запущено {count(t.started)}, завершено {count(t.finished)}
      </p>
      <h3>Картинки и веб-поиск</h3>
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
                  {count(
                    data.operations
                      .filter((v) => v.operation === k)
                      .reduce((n, v) => n + v.count, 0),
                  )}
                </dd>
              </div>
            ))}
          </dl>
          {data.operations.length > 0 && (
            <table className="report-table">
              <thead>
                <tr>
                  <th>Операция и источник</th>
                  <th>Исход</th>
                  <th>Число</th>
                  <th>Среднее время</th>
                </tr>
              </thead>
              <tbody>
                {data.operations.map((r) => (
                  <tr key={[r.operation, r.source, r.outcome].join('/')}>
                    <th>
                      {mediaLabels[r.operation]}
                      {r.source && <small>{mediaLabels[r.source]}</small>}
                    </th>
                    <td>{mediaLabels[r.outcome]}</td>
                    <td>{count(r.count)}</td>
                    <td>{ms(r.meanMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </>
  );
}
function startCovered(at: number | null, through: number) {
  return at !== null && at <= through;
}
export function ChatReports({
  chat,
  client,
  kind,
  period,
  setPeriod,
}: {
  chat: CabinetChat;
  client: CabinetClient;
  kind: 'activity' | 'tokens';
  period: CabinetPeriod;
  setPeriod: (p: CabinetPeriod) => void;
}) {
  const [state, setState] = useState<CabinetReport | string>('Загружаем отчёт…');
  const [retry, setRetry] = useState(0),
    [metric, setMetric] = useState<Exclude<Measure, 'tokens'>>('requests');
  useEffect(() => {
    let active = true;
    setState('Загружаем отчёт…');
    void client
      .detail<CabinetReport>({
        operation: 'report',
        chatId: chat.chatId,
        generation: chat.generation,
        period,
      })
      .then((v) => {
        if (active) setState(v);
      })
      .catch((e: Error) => {
        if (active) setState(e.message);
      });
    return () => {
      active = false;
    };
  }, [chat.chatId, chat.generation, client, period, retry]);
  return (
    <section className="reports">
      <h3>{kind === 'tokens' ? 'Расход токенов' : 'Активность беседы'}</h3>
      <div className="periods" aria-label="Период UTC">
        {cabinetPeriods.map((p) => (
          <button key={p} aria-pressed={p === period} onClick={() => setPeriod(p)}>
            {periods[p]}
          </button>
        ))}
      </div>
      {typeof state === 'string' ? (
        <p role="status">
          {state}{' '}
          {state !== 'Загружаем отчёт…' && (
            <button className="subtle" onClick={() => setRetry((v) => v + 1)}>
              Повторить
            </button>
          )}
        </p>
      ) : (
        <>
          <p>
            {utc(state.from, { day: 'numeric', month: 'long', year: 'numeric' })} —{' '}
            {utc(state.through, {
              day: 'numeric',
              month: 'long',
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            UTC
          </p>
          {boundary(state.startedAt, state.from, state.through) && (
            <p>{boundary(state.startedAt, state.from, state.through)}</p>
          )}
          {state.total && (
            <>
              {kind === 'activity' && (
                <label>
                  Показатель{' '}
                  <select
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
                  </select>
                </label>
              )}
              <HistoryChart
                key={period + kind + metric}
                data={state}
                measure={kind === 'tokens' ? 'tokens' : metric}
              />
              {kind === 'activity' ? <ActivityTable data={state} /> : <TokenTable data={state} />}
            </>
          )}
        </>
      )}
    </section>
  );
}
