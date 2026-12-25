import { ChatAccess } from './ControlPanel';
import { CabinetNavigation, CabinetSession } from '../app/CabinetNavigation';
import { isEditor, type OwnerRoute } from '../shared/local-route';
import { TextField, FormControlLabel, Checkbox } from '@mui/material';
import { ReadWarning } from '../shared/ui/ReadWarning';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardActionArea from '@mui/material/CardActionArea';
import Chip from '@mui/material/Chip';
import List from '@mui/material/List';
import Typography from '@mui/material/Typography';
import { LiveChanges } from '../shared/live/LiveChanges';
import { LiveStatus } from '../shared/live/LiveStatus';
import { useCabinetWatch } from '../shared/live/useCabinetWatch';
import { useChatList } from './useChatList';
import { CabinetError } from '../shared/api';
import { SectionErrorBoundary } from '../shared/ui/SectionErrorBoundary';
import { CabinetErrorPage } from '../shared/ui/CabinetErrorPage';
import { ChatDetails, type ChatTab } from './ChatDetails';
import { LiveValue } from '../shared/ui/LiveValue';
import { CoverageNotice } from '../shared/ui/CoverageNotice';
import { useContext, useEffect, useState, useCallback, useLayoutEffect, useRef } from 'react';
import {
  pauseReasons,
  type CabinetChat,
  type CabinetChats,
} from '../../../src/contracts/cabinet-bot';
import type { CabinetClient, Screen } from '../shared/api';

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
  route,
  navigate,
}: {
  route?: OwnerRoute | undefined;
  navigate?: (next?: OwnerRoute, replace?: boolean) => void;
  client: CabinetClient;
  access: (s: Screen) => void;
}) {
  const session = useContext(CabinetSession);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const [fallback, select] = useState<OwnerRoute>();
  const [search, find] = useState('');
  const [paused, filterPaused] = useState(false);
  const target = navigate ? route : fallback;
  const tab = target?.section ?? 'details';
  function go(chat: CabinetChat | null, section: ChatTab = 'details', replace = false) {
    const next: OwnerRoute | undefined = chat
      ? { view: 'owner', section, chatId: chat.chatId, generation: chat.generation }
      : undefined;
    select(next);
    navigate?.(next, replace);
  }
  const [metric, selectMetric] = useState<'images' | 'web' | 'messages'>();
  const selectedId = target?.chatId;
  function denied(e: CabinetError) {
    if (e.reason === 'stale_request') {
      go(null, 'details', true);
      refresh();
    } else access(e.reason === 'sign_in_required' ? (client.mini ? 'reopen' : 'signin') : 'denied');
  }
  const watch = useCabinetWatch(
    client,
    'owner',
    target ?? undefined,
    denied,
    target ? tab : 'list',
  );
  const stamp = selectedId ? watch.changes?.settings : watch.changes?.list;
  const read = useChatList<CabinetChats>(
    client,
    watch.changes === null ? undefined : (stamp ?? ''),
    reload,
    async (signal) => {
      const list: CabinetChat[] = [];
      let cursor: CabinetChats['next'] = null,
        day: number | undefined;
      do {
        const page = await client.chats(cursor, signal);
        if (typeof page === 'string')
          throw new CabinetError(page, 'Данные бота временно недоступны');
        if ((day !== undefined && day !== page.day) || (cursor && page.next && page.next <= cursor))
          throw new Error();
        day = page.day;
        list.push(...page.chats);
        if (!page.next) return { ...page, chats: list };
        cursor = page.next;
      } while (!signal.aborted);
      throw new Error();
    },
    tab === 'diagnostics' ? 'verify' : 'live',
  );
  useEffect(() => {
    const e = read?.error;
    if (
      e instanceof CabinetError &&
      (e.reason === 'denied' || e.reason === 'signin' || e.reason === 'reopen')
    )
      access(e.reason);
  }, [read?.error, access]);
  const result = read?.data ?? (read?.error ? 'failed' : 'loading');
  const selected =
    typeof result === 'object' ? result.chats.find((row) => row.chatId === selectedId) : undefined;
  const matches =
    typeof result === 'object'
      ? result.chats.filter(
          (c) =>
            (!paused || c.state === 'uncertain') &&
            (c.chatId + ' ' + (c.title ?? ''))
              .toLocaleLowerCase('ru')
              .includes(search.trim().toLocaleLowerCase('ru')),
        )
      : [];
  const invalid =
    target &&
    typeof result === 'object' &&
    (!selected ||
      selected.generation !== target.generation ||
      (selected.kind !== 'group' &&
        (tab === 'controls' ||
          isEditor(tab) ||
          tab === 'members' ||
          tab === 'conversation' ||
          tab === 'overview')));
  useLayoutEffect(() => {
    if (invalid) go(null, 'details', true);
  }, [invalid]);
  const openedFrom = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!selectedId && openedFrom.current) {
      document.getElementById(openedFrom.current)?.focus();
      openedFrom.current = null;
    }
  }, [selectedId]);
  if ((!selected || invalid) && watch.access !== 'open')
    return <ChatAccess section={tab} client={client} watch={watch} back={() => go(null)} />;
  if (selected && !invalid)
    return (
      <ChatAccess section={tab} client={client} watch={watch} back={() => go(null)}>
        <LiveChanges.Provider value={watch.changes}>
          <SectionErrorBoundary
            section="карточку диалога"
            key={selected.chatId}
            resetKey={selected.generation + '/' + tab}
            navigation={
              <>
                <Button onClick={() => go(null)}>К списку диалогов</Button>
                {session && (
                  <Button disabled={session.busy} onClick={session.logout}>
                    Выйти
                  </Button>
                )}
              </>
            }
          >
            <ChatDetails
              chat={selected}
              connection={
                read?.current ? 'current' : read?.error && !read.refreshing ? 'failed' : 'checking'
              }
              initialMetric={metric}
              denied={denied}
              tab={tab}
              setTab={(v) => go(selected, v)}
              client={client}
              liveStatus={watch.status}
              refresh={refresh}
              back={() => go(null)}
            />
          </SectionErrorBoundary>
        </LiveChanges.Provider>
      </ChatAccess>
    );
  return (
    <LiveChanges.Provider value={watch.changes}>
      <CabinetNavigation view="owner">
        <section className="workspace" aria-labelledby="chats-title">
          <div className="workspace-heading" hidden={!!selected}>
            <div>
              <Typography variant="body2" color="text.secondary">
                Активность за сегодня · UTC
              </Typography>
              <LiveStatus status={watch.status} />
            </div>
            <Button variant="outlined" onClick={() => setReload((n) => n + 1)}>
              Обновить список
            </Button>
          </div>
          <div className="workspace-heading">
            <TextField
              size="small"
              type="search"
              label="Поиск по названию или ID"
              value={search}
              onChange={(e) => find(e.target.value)}
            />
            <FormControlLabel
              control={
                <Checkbox checked={paused} onChange={(_, checked) => filterPaused(checked)} />
              }
              label="Только на паузе"
            />
          </div>
          <ReadWarning read={read} section="список диалогов" />
          {result === 'loading' ? (
            <Alert severity="info" role="status">
              Загружаем диалоги…
            </Alert>
          ) : result === 'failed' ? (
            <CabinetErrorPage section="список диалогов" retry={refresh} />
          ) : result.chats.length === 0 ? (
            <Alert severity="info" role="status">
              Подключённых диалогов пока нет.
            </Alert>
          ) : (
            <div className="chat-layout">
              {!selected && (
                <CoverageNotice
                  sources={result.chats.map((row) => ({
                    name: 'обращений с картинками и веб-поиском',
                    start: row.startedAt,
                    from: result.day,
                    through: result.through,
                  }))}
                />
              )}
              <List disablePadding className="chat-list" hidden={!!selected}>
                {matches.length === 0 && <li>Подходящих диалогов нет.</li>}
                {matches.map((chat) => (
                  <Card component="li" variant="outlined" key={chat.chatId + '/' + chat.generation}>
                    <CardActionArea
                      className="chat-row"
                      id={'chat-' + chat.chatId}
                      aria-pressed={selected?.chatId === chat.chatId}
                      onClick={(event) => {
                        openedFrom.current = event.currentTarget.id;
                        selectMetric(undefined);
                        go(chat);
                      }}
                    >
                      <span className="chat-row-identity">
                        <Typography component="strong" variant="subtitle1" sx={{ fontWeight: 600 }}>
                          {chat.title ?? chat.chatId}
                        </Typography>
                        <Typography component="span" variant="body2" color="text.secondary">
                          VK · {chat.kind === 'group' ? 'Групповая беседа' : 'Личный диалог'}
                          {chat.mode ? ' · ' + modes[chat.mode] : ''}
                          {chat.title && ' · ' + chat.chatId}
                        </Typography>
                      </span>
                      <Chip
                        component="span"
                        sx={
                          chat.state === 'uncertain'
                            ? {
                                color: 'var(--cabinet-warning)',
                                borderColor: 'var(--cabinet-warning-border)',
                                backgroundColor: 'var(--cabinet-warning-bg)',
                              }
                            : {}
                        }
                        size="small"
                        variant="outlined"
                        color={
                          chat.state === 'uncertain'
                            ? 'warning'
                            : chat.enabled
                              ? 'primary'
                              : 'default'
                        }
                        label={
                          chat.state === 'uncertain'
                            ? 'На паузе'
                            : chat.enabled
                              ? 'Бот включён'
                              : 'Бот выключен'
                        }
                      />
                      {chat.state === 'uncertain' && chat.reason && (
                        <Typography component="span" variant="caption" className="paused">
                          {pauseReasons[chat.reason]}
                        </Typography>
                      )}
                    </CardActionArea>
                    <div className="counts-link">
                      <div className="chat-counts">
                        {(['messages', 'images', 'web'] as const).map((key) => {
                          if (
                            key === 'messages' &&
                            (chat.todayMessages === undefined || chat.kind !== 'group')
                          )
                            return null;
                          const label = {
                            messages: 'Сообщений в журнале',
                            images: 'С картинками',
                            web: 'С веб-поиском',
                          }[key];
                          const value =
                            key === 'messages'
                              ? chat.todayMessages!.toLocaleString('ru-RU')
                              : chat.startedAt === null || chat.startedAt > result.through
                                ? 'Нет данных'
                                : chat[key];
                          return (
                            <Button
                              key={key}
                              id={key + '-' + chat.chatId}
                              aria-label={label + ' за сегодня · ' + (chat.title ?? chat.chatId)}
                              onClick={(event) => {
                                openedFrom.current = event.currentTarget.id;
                                selectMetric(key);
                                go(chat, key === 'messages' ? 'conversation' : 'activity');
                              }}
                            >
                              {label}{' '}
                              <b>
                                <LiveValue>{value}</LiveValue>
                              </b>
                            </Button>
                          );
                        })}
                      </div>
                      {chat.startedAt !== null &&
                        chat.startedAt > result.day &&
                        chat.startedAt <= result.through && (
                          <small>Данные с {utcTime(chat.startedAt)} UTC</small>
                        )}
                    </div>
                  </Card>
                ))}
              </List>
            </div>
          )}
        </section>
      </CabinetNavigation>
    </LiveChanges.Provider>
  );
}
