import { lazy, Suspense, useEffect, useId, useState } from 'react';
import type { CabinetClient } from './api';
import type { MemberChatList, MemberReport } from '../../src/contracts/cabinet-participants';
import type { CabinetTarget } from '../../src/contracts/cabinet-bot';
import type { CabinetPeriod } from '../../src/contracts/cabinet-reports';
import type { UserId } from '../../src/contracts/identifiers';
import { coverageLabels, MemberMovementChart } from './MemberMovementChart';

const MemberActivityTable = lazy(() => import('./MemberActivityTable'));
const periods = { today: 'День', week: 'Неделя', month: 'Месяц', year: 'Год' } as const;
const categories = {
  movements: 'Движение состава',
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
            Участников по последней сверке <strong>{data.people.toLocaleString('ru-RU')}</strong> ·{' '}
            {fmt(data.snapshotAt)}
          </>
        )}
        {data.snapshotAt !== null && !data.rosterComplete && ' · требуется новая сверка'}
      </p>
      {n && (
        <dl className="movement-totals">
          <div>
            <dt>Вступления</dt>
            <dd>{n.joined}</dd>
            <dd>Разных людей {n.joinedPeople}</dd>
          </div>
          <div>
            <dt>Уходы</dt>
            <dd>{n.departed}</dd>
            <dd>Разных людей {n.departedPeople}</dd>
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
      <MemberMovementChart key={data.period + '/' + data.from} data={data} />
      {n && (
        <p className="member-note">
          Добровольных выходов {n.voluntary} · Исключений {n.removed}
        </p>
      )}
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
  const titleId = useId();
  const [period, setPeriod] = useState<CabinetPeriod>('today');
  const [size, setSize] = useState(10);
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState<{ after: UserId; firstPage: number }[]>([]);
  const [reload, setReload] = useState(0);
  const scope = [chat.chatId, chat.generation, view, period, reload].join('/');
  const cursor = cursors.at(-1);
  const after = cursor?.after;
  const firstPage = cursor?.firstPage ?? 0;
  const key = scope + '/' + (after ?? '');
  const [result, setResult] = useState<{
    scope: string;
    key: string;
    value: MemberReport | string;
  }>();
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
        if (active) setResult({ scope, key, value });
      })
      .catch((e: unknown) => {
        if (active)
          setResult({
            scope,
            key,
            value: e instanceof Error ? e.message : 'Данные бота временно недоступны',
          });
      });
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [key, scope, client, after, chat.chatId, chat.generation, view, period]);
  const data = result?.scope === scope ? result.value : undefined;
  const loadingPage = result?.key !== key;
  function first() {
    setPage(0);
    setCursors([]);
  }
  function changePage(next: number) {
    if (!data || typeof data === 'string' || loadingPage) return;
    if (next < firstPage) setCursors((prev) => prev.slice(0, -1));
    else if ((next - firstPage) * size >= data.members.length && data.next) {
      setCursors([...cursors, { after: data.next, firstPage: next }]);
    }
    setPage(next);
  }
  return (
    <section className="participant-report">
      <h3>Участники</h3>
      <div className="member-toolbar">
        <div className="periods member-periods" role="group" aria-label="Период отчёта">
          {(Object.keys(periods) as CabinetPeriod[]).map((id) => (
            <button
              key={id}
              aria-pressed={id === period}
              onClick={() => {
                if (id !== period) {
                  first();
                  setPeriod(id);
                }
              }}
            >
              {periods[id]}
            </button>
          ))}
        </div>
        <button className="subtle member-refresh" onClick={() => setReload((n) => n + 1)}>
          Обновить отчёт
        </button>
      </div>
      {!data || typeof data === 'string' ? (
        <p role="status">{data ?? 'Загружаем участников…'}</p>
      ) : (
        <>
          <Movements data={data} />
          <details>
            <summary>Полнота наблюдения</summary>
            <dl className="report-list">
              {(Object.keys(categories) as (keyof typeof categories)[]).map((key) => (
                <div key={key}>
                  <dt>{categories[key]}</dt>
                  <dd>
                    {coverageLabels[data.coverage[key]]}
                    {data.starts[key] !== null && ' · с ' + fmt(data.starts[key])}
                  </dd>
                </div>
              ))}
            </dl>
          </details>
          <h4 className="member-section-title" id={titleId}>
            Активность участников
          </h4>
          <p className="member-period-note">
            Сообщения, обращения и токены за период{' '}
            <strong>{dateTime.formatRange(data.from, data.through)} UTC</strong>
          </p>
          <p className="member-note">
            Последнее сообщение указано за всю доступную историю беседы.
          </p>
          {(['messages', 'requests', 'tokens'] as const).some(
            (k) => data.coverage[k] !== 'complete',
          ) && (
            <ul className="member-coverage">
              {(['messages', 'requests', 'tokens'] as const)
                .filter((k) => data.coverage[k] !== 'complete')
                .map((k) => (
                  <li key={k}>
                    {categories[k]} · {coverageLabels[data.coverage[k]].toLowerCase()}
                    {data.coverage[k] === 'partial' &&
                      data.starts[k] !== null &&
                      data.starts[k] > data.from &&
                      ' с ' + fmt(data.starts[k])}
                  </li>
                ))}
            </ul>
          )}
          {loadingPage ? (
            <p role="status">Загружаем страницу…</p>
          ) : (
            <Suspense fallback={<p role="status">Загружаем таблицу…</p>}>
              <MemberActivityTable
                titleId={titleId}
                data={data}
                firstPage={firstPage}
                page={Math.min(
                  page,
                  firstPage + Math.max(0, Math.ceil(data.members.length / size) - 1),
                )}
                size={size}
                onPage={changePage}
                onSize={(n) => {
                  first();
                  setSize(n);
                }}
              />
            </Suspense>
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
      <section className="panel local-participant-panel">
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
