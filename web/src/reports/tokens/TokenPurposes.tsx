import type {
  CostRow,
  PurposeReport,
  Purpose,
  SummaryCosts,
  WorkCosts,
} from '../../../../src/contracts/token-breakdown';
import { liveCount } from '../reportValues';
import './token-purposes.css';
export const titles: Record<Purpose, string> = {
  main: 'Основная модель',
  subagent: 'Помощники',
  initiative: 'Самостоятельные реплики',
  profile_update: 'Обновление профилей',
  gate_name: 'Обращение по имени',
  gate_initiative: 'Оценка инициативы',
  summary: 'Сжатие контекста',
  recap: 'Пересказ по просьбе',
  fragment: 'Фон · фрагменты',
  day: 'Фон · дни',
  rolling: 'Фон · недели',
  mode: 'Выбор режима',
  other: 'Прочие вызовы',
  legacy: 'До начала детализации',
};
const reasons: Record<SummaryCosts['reason'], string> = {
  unknown: 'Причина неизвестна',
  batch: 'Набирается порция',
  quota: 'Ожидание квоты',
  busy: 'Повтор отложен',
  access: 'Нет доступа',
  output: 'Достигнут предел ответа',
  time: 'Истекло время',
  ready: 'Обработка завершена',
};
const states: Record<WorkCosts['state'], string> = {
  pending: 'План без подтверждения',
  confirmed: 'С планом',
  direct: 'Прямой ответ',
  none: 'Без плана',
  static: 'Статичный план',
};
const outcomes: Record<WorkCosts['outcome'], string> = {
  running: 'в работе',
  delivered: 'доставлено',
  interrupted: 'остановлено',
  failed: 'отказ',
  unknown: 'доставка неизвестна',
  completed: 'выполнено',
};
const time = (ms: number | null) =>
  ms === null
    ? 'нет замера'
    : ms < 1000
      ? ms + ' мс'
      : (ms / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' с';
const date = (at: number | null) =>
  at === null
    ? 'нет сведений'
    : new Date(at).toLocaleString('ru-RU', {
        timeZone: 'UTC',
        dateStyle: 'short',
        timeStyle: 'short',
      }) + ' UTC';
function Amount({ n, missing }: { n: string; missing: string }) {
  return (
    <span>
      {liveCount(n)}
      {missing !== '0' && <small>Без замера · {liveCount(missing)}</small>}
    </span>
  );
}
function CostRows({ rows }: { rows: CostRow[] }) {
  if (!rows.length) return <p>Измеренных попыток за этот период нет.</p>;
  return (
    <div className="token-costs">
      <div className="token-line">
        <b>Назначение</b>
        <b>Вход</b>
        <b>Выход</b>
      </div>
      {rows.map((r) => (
        <details key={r.purpose}>
          <summary className="token-line">
            <span>{titles[r.purpose]}</span>
            <Amount n={r.input} missing={r.unknownInput} />
            <Amount n={r.output} missing={r.unknownOutput} />
          </summary>
          <p>
            Попытки · {liveCount(r.attempts)}
            {r.purpose !== 'legacy' && <> · из них повторы · {liveCount(r.repeats)}</>}
          </p>
          <p>
            Рассуждения внутри выхода · {liveCount(r.reasoning)}
            {r.withoutReasoning !== '0' && <> · без разбивки · {liveCount(r.withoutReasoning)}</>}
          </p>
          {r.estimates && (
            <p>
              Оценка входа в байтовой модели. История и инструкции ·{' '}
              {liveCount(r.estimates.history)}, схемы · {liveCount(r.estimates.schema)}, результаты
              инструментов · {liveCount(r.estimates.tool)}.
            </p>
          )}
        </details>
      ))}
    </div>
  );
}
function Work({ item: w }: { item: WorkCosts }) {
  return (
    <details className="token-work">
      <summary>
        {states[w.state]} · {outcomes[w.outcome]} · {w.count}
      </summary>
      <p>
        Всего · {time(w.total)}. Очередь · {time(w.waiting)}. Выбор режима · {time(w.mode)}. До
        подтверждения первого плана · {time(w.firstPlan)}. Паузы · {time(w.pause)}.
      </p>
      {w.stages.map((s) => (
        <section key={s.number}>
          <h5>
            {s.number ? 'Этап ' + s.number : 'До этапов'} · {time(s.ms)}
          </h5>
          <p>Ожидание инструментов · {time(s.tool)}</p>
          <CostRows rows={s.rows} />
        </section>
      ))}
      <p>
        Сборка · {time(w.assembly)}. Загрузка файлов · {time(w.upload)}. Попытки отправки ·{' '}
        {w.sends}. Последняя отправка до квитанции · {time(w.delivery)}.
      </p>
    </details>
  );
}
export function TokenPurposes({ report }: { report: PurposeReport }) {
  const s = report.summary;
  return (
    <section className="token-purposes">
      <h4>По назначению</h4>
      <p>
        Начало детализации · {date(report.startedAt)}. Каждая попытка входит в итог один раз.
        Раскройте строку для подробностей.
      </p>
      <CostRows rows={report.rows} />
      {s && (
        <details className="token-work">
          <summary>Подготовка пересказа</summary>
          <p>
            За последние 24 часа подтверждено · {liveCount(s.confirmed)}, удержано ·{' '}
            {liveCount(s.reserved)}. Удержания в расход не входят.
          </p>
          <p>
            Готовые фрагменты · {s.ready.fragment}, дни · {s.ready.day}, недели · {s.ready.rolling}.
            Последняя граница · {date(s.readyThrough)}.
          </p>
          <p>
            Сообщений в ожидании · {s.pending ?? 'неизвестно'}. {reasons[s.reason]}.
          </p>
          <p>
            За выбранный период использовано готовых результатов · {s.hits}, повторных попыток ·{' '}
            {s.retries}.
          </p>
        </details>
      )}
      {!!report.work.length && (
        <>
          <h4>Время и этапы</h4>
          <p>
            Суммы по работам, начатым за период. Время до первого плана включено в итог.
            Параллельные вызовы могут пересекаться. Токены этапов уже входят в расход выше.
          </p>
          {report.work.map((w) => (
            <Work key={w.state + '-' + w.outcome} item={w} />
          ))}
        </>
      )}
    </section>
  );
}
