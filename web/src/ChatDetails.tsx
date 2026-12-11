import { ChatParticipants } from './ChatParticipants';
import { ChatReports } from './ChatReports';
import type { CabinetPeriod } from '../../src/contracts/cabinet-reports';
import { mediaLabels } from './media-labels';
import { ChatBudget } from './ChatBudget';
import { ChatReconnection, ResetReceipt } from './ChatReconnection';
import { ChatSettings } from './ChatSettings';
import { useEffect, useRef, useState } from 'react';
import type {
  CabinetChat,
  CabinetDiagnostics,
  CabinetTrace,
} from '../../src/contracts/cabinet-bot';
import type { CabinetClient } from './api';

const label = (code: string) => mediaLabels[code] ?? code;
function Trace({ trace, media = true }: { trace: CabinetTrace | null; media?: boolean }) {
  if (!trace) return <p>Нет доступной диагностики за срок хранения.</p>;
  return (
    <>
      <p>
        {new Date(trace.at).toLocaleString('ru', { timeZone: 'UTC' })} UTC · {label(trace.delivery)}
      </p>
      <p>
        {[trace.cause, trace.reason]
          .filter((v) => v != null)
          .map(label)
          .join(' · ')}
      </p>
      {media && trace.media.length > 0 && (
        <ul>
          {trace.media.map((e, i) => (
            <li key={i}>
              {[e.operation, e.source, e.outcome]
                .filter((v) => v != null)
                .map(label)
                .join(' · ')}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
export function ChatDetails({
  chat,
  client,
  back,
  tab,
  setTab,
  refresh,
}: {
  chat: CabinetChat;
  client: CabinetClient;
  back: () => void;
  tab: 'details' | 'activity' | 'tokens' | 'members';
  setTab: (value: 'details' | 'activity' | 'tokens' | 'members') => void;
  refresh: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, [chat.chatId]);
  const [diagnostics, setDiagnostics] = useState<CabinetDiagnostics | string>(
    'Загружаем диагностику…',
  );
  const [period, setPeriod] = useState<CabinetPeriod>('today');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    void client
      .detail({ operation: 'diagnostics', chatId: chat.chatId, generation: chat.generation })
      .then((data) => {
        if (current) setDiagnostics(data);
      })
      .catch((error: unknown) => {
        if (current)
          setDiagnostics(
            error instanceof Error ? error.message : 'Данные бота временно недоступны',
          );
      });
    return () => {
      current = false;
    };
  }, [client, chat.chatId, chat.generation, reload]);
  return (
    <section className="chat-details">
      <button className="subtle" onClick={back}>
        К списку диалогов
      </button>
      <h1 ref={title} id="chat-detail-title" tabIndex={-1}>
        {chat.title ?? chat.chatId}
      </h1>
      <p>
        {chat.chatId} · Поколение {chat.generation}
      </p>
      <nav className="report-nav" aria-label="Раздел диалога">
        {(
          [
            ['details', 'Беседа'],
            ['activity', 'Активность'],
            ['tokens', 'Токены'],
            ...(chat.kind === 'group' ? [['members', 'Участники'] as const] : []),
          ] as const
        ).map(([id, name]) => (
          <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
            {name}
          </button>
        ))}
      </nav>
      {tab === 'members' ? (
        <ChatParticipants
          key={chat.chatId + '/' + chat.generation}
          chat={chat}
          client={client}
          view="owner"
        />
      ) : tab !== 'details' ? (
        <ChatReports chat={chat} client={client} kind={tab} period={period} setPeriod={setPeriod} />
      ) : (
        <>
          {chat.state === 'uncertain' && (
            <ChatReconnection chat={chat} client={client} refresh={refresh} />
          )}
          {chat.state === 'active' && <ResetReceipt client={client} chat={chat} />}
          {chat.state === 'active' && (
            <ChatSettings client={client} chat={chat} changed={refresh} reload={reload} />
          )}
          {chat.state === 'active' && <ChatBudget chat={chat} client={client} reload={reload} />}
          <h3>Последний подтверждённый ответ</h3>
          {typeof diagnostics === 'string' ? (
            <p role="status">{diagnostics}</p>
          ) : (
            <>
              <Trace media={false} trace={diagnostics.delivered} />
              <h3>Последнее обращение</h3>
              <Trace trace={diagnostics.latest} />
            </>
          )}
          <button className="subtle" onClick={() => setReload((v) => v + 1)}>
            Обновить карточку
          </button>
        </>
      )}
    </section>
  );
}
