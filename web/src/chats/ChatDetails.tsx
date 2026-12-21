import { ReadWarning } from '../shared/ui/ReadWarning';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { ChatParticipants } from '../reports/participants/ChatParticipants';
import { ChatReports } from '../reports/ChatReports';
import type { CabinetPeriod } from '../../../src/contracts/cabinet-reports';
import { mediaLabels } from '../shared/media-labels';
import { useResetReceipt } from './settings/useResetReceipt';
import { useChatCommand } from './settings/useChatCommand';
import { ChatBudget } from './settings/ChatBudget';
import { ChatReconnection, ResetReceipt } from './settings/ChatReconnection';
import { ChatSettings } from './settings/ChatSettings';
import { LiveStatus } from '../shared/live/LiveStatus';
import { useLiveRead } from '../shared/live/useLiveRead';
import { useLiveStamp } from '../shared/live/LiveChanges';
import { useEffect, useRef, useState } from 'react';
import type { CabinetChat, CabinetTrace } from '../../../src/contracts/cabinet-bot';
import type { CabinetClient } from '../shared/api';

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
  liveStatus,
}: {
  chat: CabinetChat;
  client: CabinetClient;
  back: () => void;
  tab: 'details' | 'activity' | 'tokens' | 'members';
  setTab: (value: 'details' | 'activity' | 'tokens' | 'members') => void;
  refresh: () => void;
  liveStatus?: Parameters<typeof LiveStatus>[0]['status'];
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, [chat.chatId]);
  const [period, setPeriod] = useState<CabinetPeriod>('today');
  const [reload, setReload] = useState(0);
  const stamp = useLiveStamp('diagnostics');
  const diagnostic = useLiveRead(
    'diagnostics/' + chat.chatId + '/' + chat.generation,
    tab === 'details' && stamp !== undefined ? stamp + '/' + reload : undefined,
    (_, signal) =>
      client.detail(
        { operation: 'diagnostics', chatId: chat.chatId, generation: chat.generation },
        signal,
      ),
  );
  const diagnostics = diagnostic?.data ?? diagnostic?.error?.message ?? 'Загружаем диагностику…';
  return (
    <section className="chat-details">
      <Button variant="text" onClick={back}>
        К списку диалогов
      </Button>
      <Typography component="h1" variant="h4" ref={title} id="chat-detail-title" tabIndex={-1}>
        {chat.title ?? chat.chatId}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {chat.chatId} · Поколение {chat.generation}
      </Typography>
      {liveStatus && <LiveStatus status={liveStatus} />}
      <Tabs
        className="report-nav"
        aria-label="Раздел диалога"
        value={tab}
        variant="scrollable"
        scrollButtons="auto"
        allowScrollButtonsMobile
        onChange={(_, next: typeof tab) => setTab(next)}
      >
        {(
          [
            ['details', 'Беседа'],
            ['activity', 'Активность'],
            ['tokens', 'Токены'],
            ...(chat.kind === 'group' ? [['members', 'Участники'] as const] : []),
          ] as const
        ).map(([id, name]) => (
          <Tab
            key={id}
            value={id}
            id={'chat-tab-' + id}
            aria-controls="chat-tab-panel"
            label={name}
          />
        ))}
      </Tabs>
      <div role="tabpanel" id="chat-tab-panel" aria-labelledby={'chat-tab-' + tab}>
        {tab === 'members' ? (
          <ChatParticipants
            key={chat.chatId + '/' + chat.generation}
            chat={chat}
            client={client}
            view="owner"
          />
        ) : tab !== 'details' ? (
          <ChatReports
            chat={chat}
            client={client}
            kind={tab}
            period={period}
            setPeriod={setPeriod}
          />
        ) : (
          <>
            <ChatControls
              key={chat.chatId}
              client={client}
              chat={chat}
              refresh={refresh}
              reload={reload}
            />
            <Paper component="section" variant="outlined" className="content-card">
              <Typography component="h2" variant="h6">
                Последний подтверждённый ответ
              </Typography>
              <ReadWarning read={diagnostic} section="диагностику" />
              {typeof diagnostics === 'string' ? (
                <p role="status">{diagnostics}</p>
              ) : (
                <>
                  <Trace media={false} trace={diagnostics.delivered} />
                  <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
                    Последнее обращение
                  </Typography>
                  <Trace trace={diagnostics.latest} />
                </>
              )}
              <Button variant="text" onClick={() => setReload((v) => v + 1)}>
                Обновить карточку
              </Button>
            </Paper>
          </>
        )}
      </div>
    </section>
  );
}

interface ControlsProps {
  client: CabinetClient;
  chat: CabinetChat;
  refresh: () => void;
  reload: number;
}
function ChatControls(props: ControlsProps) {
  // Квитанция описывает решение по прежнему поколению даже после создания нового.
  const receipt = useResetReceipt(props.client, props.chat);
  return <GenerationControls key={props.chat.generation} {...props} receipt={receipt} />;
}
function GenerationControls({
  client,
  chat,
  refresh,
  reload,
  receipt,
}: ControlsProps & { receipt: ReturnType<typeof useResetReceipt> }) {
  // Смена состояния подключения меняет набор форм, но сверка прежней команды продолжается.
  const [settingsVersion, updateSettings] = useState(0);
  const [budgetVersion, updateBudget] = useState(0);
  const mode = useChatCommand(
    client,
    chat,
    () => {
      updateSettings((v) => v + 1);
      refresh();
    },
    'mode',
  );
  const budget = useChatCommand(client, chat, () => updateBudget((v) => v + 1), 'budget');
  const resume = useChatCommand(client, chat, refresh, 'continue');
  if (chat.state === 'uncertain')
    return (
      <>
        <ChatReconnection
          key={chat.revision}
          chat={chat}
          client={client}
          refresh={refresh}
          command={resume}
          receipt={receipt}
        />
        {mode.message && <p role="status">{mode.message}</p>}
        {budget.message && <p role="status">{budget.message}</p>}
      </>
    );
  return (
    <>
      {resume.message && <p role="status">{resume.message}</p>}
      <ResetReceipt receipt={receipt} />
      <ChatSettings client={client} chat={chat} cmd={mode} reload={reload + settingsVersion} />
      <ChatBudget chat={chat} client={client} cmd={budget} reload={reload + budgetVersion} />
    </>
  );
}
