import { useEffect, useState } from 'react';
import type { CabinetClient } from './api';
import type {
  MemberChatList,
  MemberReport,
  Coverage,
  MemberActivity,
} from '../../src/contracts/cabinet-participants';
import type { CabinetTarget } from '../../src/contracts/cabinet-bot';
import type { CabinetPeriod, SplitAmounts } from '../../src/contracts/cabinet-reports';
import type { UserId } from '../../src/contracts/identifiers';

const periods = { today: 'Сегодня', week: 'Неделя', month: 'Месяц', year: 'Год' } as const;
const states: Record<Coverage, string> = {
  none: 'Нет данных',
  partial: 'Неполные данные',
  complete: 'Полные данные',
};
const fmt = (at: number | null) =>
  at === null
    ? 'Нет данных'
    : new Date(at).toLocaleString('ru-RU', {
        timeZone: 'UTC',
        dateStyle: 'short',
        timeStyle: 'short',
      }) + ' UTC';

function Tokens({ amount }: { amount: SplitAmounts | null }) {
  if (!amount) return <>Нет данных</>;
  return (
    <>
      {BigInt(amount.input).toLocaleString('ru')} / {BigInt(amount.output).toLocaleString('ru')}
      {(amount.unknownInput !== '0' || amount.unknownOutput !== '0') && (
        <small>
          Частично · без замера входа {amount.unknownInput}, выхода {amount.unknownOutput}
        </small>
      )}
    </>
  );
}
function Person({ person }: { person: MemberActivity }) {
  return (
    <tr>
      <th scope="row">{person.name ?? person.user}</th>
      <td data-label="Сообщения">{person.messages ?? 'Нет данных'}</td>
      <td data-label="Последнее сообщение">{fmt(person.lastMessage)}</td>
      <td data-label="Обращения">{person.requests ?? 'Нет данных'}</td>
      <td data-label="Модель · вход / выход">
        <Tokens amount={person.model} />
      </td>
      <td data-label="Генератор · вход / выход">
        <Tokens amount={person.generator} />
      </td>
    </tr>
  );
}
function Movements({ data }: { data: MemberReport }) {
  const n = data.total;
  const scale = Math.max(1, ...data.points.map((p) => Math.max(p.joined ?? 0, p.departed ?? 0)));
  const label = (at: number) =>
    new Date(at).toLocaleString('ru-RU', {
      timeZone: 'UTC',
      ...(data.granularity === 'hour'
        ? { hour: '2-digit' as const }
        : data.granularity === 'day'
          ? { day: 'numeric' as const, month: 'short' as const }
          : { month: 'short' as const }),
    });
  return (
    <>
      <p>
        {data.people === null ? (
          'Численность неизвестна'
        ) : (
          <>
            <strong>{data.people.toLocaleString('ru')}</strong> участников по полной сверке ·{' '}
            {fmt(data.snapshotAt)}
          </>
        )}
        {data.snapshotAt !== null && !data.rosterComplete && ' · требуется новая сверка'}
      </p>
      {n && (
        <dl className="report-list">
          <div>
            <dt>Вступления</dt>
            <dd>
              {n.joined} · разных людей {n.joinedPeople}
            </dd>
          </div>
          <div>
            <dt>Уходы</dt>
            <dd>
              {n.departed} · разных людей {n.departedPeople}
            </dd>
          </div>
          <div>
            <dt>Добровольные выходы / исключения</dt>
            <dd>
              {n.voluntary} / {n.removed}
            </dd>
          </div>
          <div>
            <dt>Прирост</dt>
            <dd>
              {n.net > 0 ? '+' : ''}
              {n.net}
            </dd>
          </div>
        </dl>
      )}
      <details open>
        <summary>
          Движение по{' '}
          {data.granularity === 'hour' ? 'часам' : data.granularity === 'day' ? 'дням' : 'месяцам'}{' '}
          UTC
        </summary>
        <table className="report-table movement-table">
          <thead>
            <tr>
              <th>Период</th>
              <th>Вступили</th>
              <th>Ушли</th>
              <th>Наблюдение</th>
            </tr>
          </thead>
          <tbody>
            {data.points.map((p) => (
              <tr key={p.at}>
                <th scope="row">{label(p.at)}</th>
                <td>
                  <span
                    className="movement-bar"
                    style={{ width: ((p.joined ?? 0) / scale) * 42 + '%' }}
                  />
                  {p.joined ?? '—'}
                </td>
                <td>
                  <span
                    className="movement-bar departure"
                    style={{ width: ((p.departed ?? 0) / scale) * 42 + '%' }}
                  />
                  {p.departed ?? '—'}
                </td>
                <td>{states[p.coverage]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      {data.intervals.length > 0 && (
        <details>
          <summary>Изменения между полными сверками</summary>
          <p>
            Точное время неизвестно. В итоги входят изменения, чей интервал целиком попал в
            выбранный период.
          </p>
          <ul>
            {data.intervals.map((i) => (
              <li key={i.from + '/' + i.through}>
                {fmt(i.from)} — {fmt(i.through)} · вступили {i.joined}, ушли {i.departed}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
export function ChatParticipants({
  client,
  chat,
  view,
}: {
  client: CabinetClient;
  chat: CabinetTarget;
  view: 'local' | 'owner';
}) {
  const [period, setPeriod] = useState<CabinetPeriod>('today');
  const [cursors, setCursors] = useState<UserId[]>([]);
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ key: string; value: MemberReport | string }>();
  const after = cursors.at(-1);
  const key = [chat.chatId, chat.generation, view, period, after, reload].join('/');
  useEffect(() => {
    let active = true;
    const refresh = () => setReload((n) => n + 1);
    window.addEventListener('focus', refresh);
    void client
      .detail<MemberReport>({
        operation: 'members',
        chatId: chat.chatId,
        generation: chat.generation,
        view,
        period,
        ...(after && { after }),
      })
      .then((value) => {
        if (active) setResult({ key, value });
      })
      .catch((e: unknown) => {
        if (active)
          setResult({
            key,
            value: e instanceof Error ? e.message : 'Данные бота временно недоступны',
          });
      });
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [key, client, after, chat.chatId, chat.generation, view, period]);
  const data = result?.key === key ? result.value : undefined;
  return (
    <section className="participant-report">
      <h3>Участники</h3>
      <label>
        Период UTC{' '}
        <select
          value={period}
          onChange={(e) => {
            setCursors([]);
            setPeriod(e.target.value as CabinetPeriod);
          }}
        >
          {Object.entries(periods).map(([id, title]) => (
            <option value={id} key={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <button className="subtle" onClick={() => setReload((v) => v + 1)}>
        Обновить отчёт
      </button>
      {!data || typeof data === 'string' ? (
        <p role="status">{data ?? 'Загружаем участников…'}</p>
      ) : (
        <>
          <Movements data={data} />
          <details>
            <summary>Полнота наблюдения</summary>
            <dl className="report-list">
              {(
                [
                  ['movements', 'Движение состава'],
                  ['messages', 'Сообщения'],
                  ['requests', 'Обращения'],
                  ['tokens', 'Токены'],
                ] as const
              ).map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>
                    {states[data.coverage[key]]} · с {fmt(data.starts[key])}
                  </dd>
                </div>
              ))}
            </dl>
          </details>
          <h4>Активность участников</h4>
          {Object.values(data.coverage).some((s) => s !== 'complete') && (
            <p>Данные за период неполны. Счётчики показывают наблюдавшуюся часть.</p>
          )}
          {data.members.length ? (
            <table className="report-table participant-table">
              <thead>
                <tr>
                  {[
                    'Имя',
                    'Сообщения',
                    'Последнее сообщение',
                    'Обращения',
                    'Модель · вход / выход',
                    'Генератор · вход / выход',
                  ].map((l) => (
                    <th scope="col" key={l}>
                      {l}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.members.map((p) => (
                  <Person key={p.user} person={p} />
                ))}
              </tbody>
            </table>
          ) : (
            <p>Участников для показа пока нет.</p>
          )}
          {(after || data.next) && (
            <nav aria-label="Страницы участников">
              {after && (
                <button className="subtle" onClick={() => setCursors((c) => c.slice(0, -1))}>
                  Назад
                </button>
              )}
              {data.next && (
                <button className="subtle" onClick={() => setCursors((c) => [...c, data.next!])}>
                  Следующая страница
                </button>
              )}
            </nav>
          )}
        </>
      )}
    </section>
  );
}
export function LocalChats({ client }: { client: CabinetClient }) {
  const [data, setData] = useState<MemberChatList | string>();
  const [selected, setSelected] = useState<MemberChatList['chats'][number]>();
  const [cursors, setCursors] = useState<UserId[]>([]);
  const after = cursors.at(-1);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setData(undefined);
    void client
      .detail<MemberChatList>({ operation: 'member_chats', ...(after && { after }) })
      .then((page) => {
        if (active) setData(page);
      })
      .catch((e: unknown) => {
        if (active) setData(e instanceof Error ? e.message : 'Данные бота временно недоступны');
      });
    return () => {
      active = false;
    };
  }, [client, after, reload]);
  if (selected)
    return (
      <section className="panel">
        <button
          className="subtle"
          onClick={() => {
            setSelected(undefined);
            setReload((n) => n + 1);
          }}
        >
          К списку моих бесед
        </button>
        <h2>{selected.title ?? selected.chatId}</h2>
        <ChatParticipants client={client} chat={selected} view="local" />
      </section>
    );
  return (
    <section className="panel">
      <h1>Мои беседы</h1>
      <button className="subtle" onClick={() => setReload((n) => n + 1)}>
        Обновить
      </button>
      {!data || typeof data === 'string' ? (
        <p role="status">{data ?? 'Загружаем беседы…'}</p>
      ) : (
        <>
          {data.chats.length ? (
            <ul className="member-groups">
              {data.chats.map((c) => (
                <li key={c.chatId}>
                  <button onClick={() => setSelected(c)}>{c.title ?? c.chatId}</button>
                  <small>{c.role === 'creator' ? 'Создатель беседы' : 'Администратор бота'}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p>Нет бесед с действующими локальными правами.</p>
          )}
          {after && (
            <button className="subtle" onClick={() => setCursors((c) => c.slice(0, -1))}>
              Назад
            </button>
          )}
          {data.next && (
            <button className="subtle" onClick={() => setCursors((c) => [...c, data.next!])}>
              Следующая страница
            </button>
          )}
        </>
      )}
    </section>
  );
}
