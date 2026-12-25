import { ChatOverview } from '../reports/ChatOverview';
import { ReadWarning } from '../shared/ui/ReadWarning';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import { CabinetNavigation } from '../app/CabinetNavigation';
import { isEditor, type Section } from '../shared/local-route';
import Typography from '@mui/material/Typography';
import { ChatParticipants } from '../reports/participants/ChatParticipants';
import { SelectedReport } from '../reports/ChatReports';
import { ConversationActivity } from '../reports/ConversationActivity';

import { mediaLabels } from '../shared/media-labels';
import { useResetReceipt } from './settings/useResetReceipt';
import { useChatCommand } from './settings/useChatCommand';
import { ChatBudget } from './settings/ChatBudget';
import { ChatReconnection, ResetReceipt } from './settings/ChatReconnection';
import { ChatSettings } from './settings/ChatSettings';
import { LiveStatus } from '../shared/live/LiveStatus';
import { useLiveRead } from '../shared/live/useLiveRead';
import { useLiveStamp } from '../shared/live/LiveChanges';
import { useEffectEvent, useLayoutEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import { ControlPanel } from './ControlPanel';
import { SectionErrorBoundary } from '../shared/ui/SectionErrorBoundary';
import {
  pauseReasons,
  type CabinetChat,
  type CabinetTrace,
} from '../../../src/contracts/cabinet-bot';
import { type CabinetClient, CabinetError } from '../shared/api';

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
export type ChatTab = Section;
type ConnectionCheck = 'checking' | 'current' | 'failed';

export function ChatDetails({
  denied,
  connection = 'current',
  chat,
  client,
  back,
  tab,
  setTab,
  refresh,
  liveStatus,
  initialMetric,
}: {
  chat: CabinetChat;
  client: CabinetClient;
  back: () => void;
  tab: ChatTab;
  setTab: (value: ChatTab) => void;
  denied?: (e: CabinetError) => void;
  connection?: ConnectionCheck;
  refresh: () => void;
  initialMetric?: 'messages' | 'web' | 'images' | undefined;
  liveStatus?: Parameters<typeof LiveStatus>[0]['status'];
}) {
  const [accessVersion, resetAccess] = useState(0);
  function closeControls(e: CabinetError) {
    if (e.reason === 'forbidden') {
      resetAccess((n) => n + 1);
      setTab('details');
      refresh();
      return;
    }
    if (denied) denied(e);
    else back();
  }
  return (
    <CabinetNavigation
      view="owner"
      initialMetric={initialMetric}
      place={{
        view: 'owner',
        scope: [chat.chatId, chat.generation, chat.enabled, chat.state, accessVersion].join('/'),
        section: tab,
        group: chat.kind === 'group',
        active: chat.state === 'active' && chat.enabled,
        connected: chat.state === 'active',
        choose: setTab,
        title: chat.title ?? chat.chatId,
        role: 'Владелец Пенька',
        back,
      }}
      status={liveStatus && <LiveStatus status={liveStatus} />}
    >
      <section className="chat-details">
        {isEditor(tab) || tab === 'controls' ? (
          chat.kind === 'group' && (
            <SectionErrorBoundary
              section="управление беседой"
              resetKey={chat.chatId + '/' + chat.generation}
            >
              {chat.state !== 'active' || !chat.enabled ? (
                <Alert
                  severity="info"
                  action={<Button onClick={() => setTab('details')}>К беседе</Button>}
                >
                  {chat.state === 'uncertain'
                    ? chat.reason
                      ? pauseReasons[chat.reason]
                      : 'Подключение приостановлено.'
                    : 'Пенёк выключен.'}{' '}
                  Чтобы продолжить, откройте «Подключение».
                </Alert>
              ) : (
                <>
                  <ControlPanel
                    section={tab === 'controls' ? 'welcome' : tab}
                    view="owner"
                    chat={chat}
                    client={client}
                    denied={closeControls}
                  />
                </>
              )}
            </SectionErrorBoundary>
          )
        ) : tab === 'overview' ? (
          <ChatOverview
            key={chat.chatId + '/' + chat.generation}
            client={client}
            chat={chat}
            view="owner"
            denied={closeControls}
          />
        ) : tab === 'conversation' ? (
          <ConversationActivity
            key={chat.chatId + '/' + chat.generation}
            client={client}
            chat={chat}
            view="owner"
            denied={closeControls}
          />
        ) : tab === 'members' ? (
          <ChatParticipants
            onDenied={closeControls}
            key={chat.chatId + '/' + chat.generation}
            chat={chat}
            client={client}
            view="owner"
          />
        ) : tab === 'tokens' || tab === 'activity' ? (
          <SelectedReport
            chat={chat}
            client={client}
            kind={tab}
            key={[chat.chatId, chat.generation, tab].join('/')}
            onDenied={closeControls}
          />
        ) : tab !== 'diagnostics' ? (
          <ChatSettingsPanel
            page={tab}
            behavior={() => setTab('behavior')}
            key={chat.chatId}
            client={client}
            chat={chat}
            refresh={refresh}
          />
        ) : (
          <Diagnostics
            key={[chat.chatId, chat.generation, chat.revision].join('/')}
            chat={chat}
            client={client}
            connection={connection}
            refresh={refresh}
            denied={denied ?? back}
            openConnection={() => setTab('details')}
          />
        )}
      </section>
    </CabinetNavigation>
  );
}

interface DiagnosticProps {
  chat: CabinetChat;
  client: CabinetClient;
  connection: ConnectionCheck;
  refresh: () => void;
  denied: (e: CabinetError) => void;
  openConnection: () => void;
}

function Diagnostics({
  chat,
  client,
  connection,
  refresh,
  denied,
  openConnection,
}: DiagnosticProps) {
  const [recovery, setRecovery] = useState<'initial' | 'rechecking' | 'manual'>('initial');
  function check() {
    setRecovery('rechecking');
    refresh();
  }
  if (connection === 'checking')
    return (
      <p role="status" aria-busy="true">
        Проверяем подключение…
      </p>
    );
  if (connection === 'failed' || recovery === 'manual')
    return (
      <Alert severity="warning" role="alert">
        Не удалось проверить подключение. <Button onClick={check}>Повторить</Button>
      </Alert>
    );
  if (chat.state === 'uncertain')
    return (
      <Paper component="section" variant="outlined" className="content-card">
        <Typography component="h2" variant="h6">
          Подключение на паузе
        </Typography>
        {chat.reason && <p>{pauseReasons[chat.reason]}</p>}
        <p role="status">Диагностика будет доступна после подтверждения подключения.</p>
        <Button variant="outlined" onClick={openConnection}>
          Открыть подключение
        </Button>
      </Paper>
    );
  return (
    <ActiveDiagnostics
      chat={chat}
      client={client}
      onAccess={(error) => {
        if (!error) setRecovery('initial');
        else if (error.reason !== 'stale_request') denied(error);
        else if (recovery === 'initial') check();
        else setRecovery('manual');
      }}
    />
  );
}

function ActiveDiagnostics({
  chat,
  client,
  onAccess,
}: {
  chat: CabinetChat;
  client: CabinetClient;
  onAccess: (error?: CabinetError) => void;
}) {
  const [reload, setReload] = useState(0);
  const stamp = useLiveStamp('diagnostics');
  const diagnostic = useLiveRead(
    client,
    stamp !== undefined ? stamp + '/' + reload : undefined,
    (_, signal) =>
      client.detail(
        { operation: 'diagnostics', chatId: chat.chatId, generation: chat.generation },
        signal,
      ),
  );
  const access = useEffectEvent(onAccess);
  useLayoutEffect(() => {
    const error = diagnostic?.error;
    if (
      error instanceof CabinetError &&
      ['stale_request', 'forbidden', 'sign_in_required'].includes(error.reason)
    )
      access(error);
    else if (diagnostic?.data) access();
  }, [diagnostic?.data, diagnostic?.error]);
  const diagnostics = diagnostic?.data ?? diagnostic?.error?.message ?? 'Загружаем диагностику…';
  return (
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
  );
}

interface ControlsProps {
  behavior: () => void;
  page: 'details' | 'budget';
  client: CabinetClient;
  chat: CabinetChat;
  refresh: () => void;
}
function ChatSettingsPanel(props: ControlsProps) {
  // Квитанция описывает решение по прежнему поколению даже после создания нового.
  const receipt = useResetReceipt(props.client, props.chat);
  return <GenerationControls key={props.chat.generation} {...props} receipt={receipt} />;
}
function GenerationControls({
  client,
  chat,
  refresh,
  receipt,
  page,
  behavior,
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
      {page === 'details' ? (
        <>
          <Typography color="text.secondary" variant="body2">
            {chat.chatId} · Поколение {chat.generation}
          </Typography>
          <ChatSettings
            behavior={behavior}
            client={client}
            chat={chat}
            cmd={mode}
            reload={settingsVersion}
          />
        </>
      ) : (
        <ChatBudget chat={chat} client={client} cmd={budget} reload={budgetVersion} />
      )}
      <Button
        onClick={() => {
          updateSettings((v) => v + 1);
          updateBudget((v) => v + 1);
        }}
      >
        Обновить карточку
      </Button>
    </>
  );
}
