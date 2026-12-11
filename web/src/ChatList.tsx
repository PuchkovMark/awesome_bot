import { ChatDetails } from './ChatDetails';
import { useEffect, useState, useCallback, useLayoutEffect, useRef } from 'react';
import { pauseReasons, type CabinetChat, type CabinetChats } from '../../src/contracts/cabinet-bot';
import type { CabinetClient, Screen } from './api';

const modes = { silent: 'Молчаливый', normal: 'Нормальный', active: 'Активный' };
const utcTime = (at: number) =>
  new Intl.DateTimeFormat('ru', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(at);

export function ChatList({
  client,
  access,
}: {
  client: CabinetClient;
  access: (s: Screen) => void;
}) {
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const [result, setResult] = useState<CabinetChats | 'loading' | 'failed'>('loading');
  const [tab, setTab] = useState<'details' | 'activity' | 'tokens' | 'members'>('details');
  const [selectedId, setSelected] = useState<CabinetChat['chatId'] | null>(null);
  const selected =
    typeof result === 'object' ? result.chats.find((row) => row.chatId === selectedId) : undefined;
  const openedFrom = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!selectedId && openedFrom.current) {
      openedFrom.current.focus();
      openedFrom.current = null;
    }
  }, [selectedId]);
  useEffect(() => {
    let active = true;

    async function load() {
      let list: CabinetChat[] = [];
      let cursor: CabinetChats['next'] = null;
      let day: number | undefined;
      do {
        const page = await client.chats(cursor);
        if (!active) return;
        if (page === 'denied' || page === 'signin' || page === 'reopen') {
          access(page);
          return;
        }
        if (page === 'error' || (day !== undefined && day !== page.day)) {
          setResult('failed');
          return;
        }
        day = page.day;
        list = list.concat(page.chats);
        if (!page.next) {
          setResult({ ...page, chats: list });
          return;
        }
        if (cursor && page.next <= cursor) {
          setResult('failed');
          return;
        }
        cursor = page.next;
      } while (active);
    }
    void load().catch(() => {
      if (active) setResult('failed');
    });
    return () => {
      active = false;
    };
  }, [client, reload, access]);
  return (
    <section className="workspace" aria-labelledby={selected ? 'chat-detail-title' : 'chats-title'}>
      <div className="workspace-heading" hidden={!!selected}>
        <div>
          <h1 id="chats-title">Диалоги</h1>
          <p>Активность за сегодня · UTC</p>
        </div>
        <button className="subtle" onClick={() => setReload((n) => n + 1)}>
          Обновить
        </button>
      </div>
      {result === 'loading' ? (
        <p role="status">Загружаем диалоги…</p>
      ) : result === 'failed' ? (
        <p role="status">Данные бота временно недоступны</p>
      ) : result.chats.length === 0 ? (
        <p role="status">Подключённых диалогов пока нет.</p>
      ) : (
        <div className="chat-layout">
          <ul className="chat-list" hidden={!!selected}>
            {result.chats.map((chat) => (
              <li key={chat.chatId}>
                <button
                  className="chat-row"
                  aria-pressed={selected?.chatId === chat.chatId}
                  onClick={(event) => {
                    openedFrom.current = event.currentTarget;
                    setTab('details');
                    setSelected(chat.chatId);
                  }}
                >
                  <strong>{chat.title ?? chat.chatId}</strong>
                  <span>
                    VK · {chat.kind === 'group' ? 'Групповая беседа' : 'Личный диалог'} ·{' '}
                    {chat.enabled ? 'Бот включён' : 'Бот выключен'}
                    {chat.mode ? ' · ' + modes[chat.mode] : ''}
                  </span>
                  {chat.state === 'uncertain' && (
                    <span className="paused">
                      На паузе · {chat.reason ? pauseReasons[chat.reason] : 'Причина не указана'}
                    </span>
                  )}
                </button>
                <button
                  className="counts-link"
                  aria-label={'Активность за сегодня · ' + (chat.title ?? chat.chatId)}
                  onClick={(event) => {
                    openedFrom.current = event.currentTarget;
                    setTab('activity');
                    setSelected(chat.chatId);
                  }}
                >
                  <span className="chat-counts">
                    <span>
                      С картинками{' '}
                      <b>
                        {chat.startedAt === null || chat.startedAt > result.through
                          ? 'Нет данных'
                          : chat.images}
                      </b>
                    </span>
                    <span>
                      С веб-поиском{' '}
                      <b>
                        {chat.startedAt === null || chat.startedAt > result.through
                          ? 'Нет данных'
                          : chat.web}
                      </b>
                    </span>
                  </span>
                  {chat.startedAt !== null &&
                    chat.startedAt > result.day &&
                    chat.startedAt <= result.through && (
                      <small>Данные с {utcTime(chat.startedAt)} UTC</small>
                    )}
                </button>
              </li>
            ))}
          </ul>
          {selected && (
            <ChatDetails
              key={selected.chatId + '@' + selected.generation}
              chat={selected}
              tab={tab}
              setTab={setTab}
              client={client}
              refresh={refresh}
              back={() => setSelected(null)}
            />
          )}
        </div>
      )}
    </section>
  );
}
