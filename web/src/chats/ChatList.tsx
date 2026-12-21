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
import { useLiveRead } from '../shared/live/useLiveRead';
import { CabinetError } from '../shared/api';
import { SectionErrorBoundary } from '../shared/ui/SectionErrorBoundary';
import { CabinetErrorPage } from '../shared/ui/CabinetErrorPage';
import { ChatDetails } from './ChatDetails';
import { LiveValue } from '../shared/ui/LiveValue';
import { CoverageNotice } from '../shared/ui/CoverageNotice';
import { useEffect, useState, useCallback, useLayoutEffect, useRef } from 'react';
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
}: {
  client: CabinetClient;
  access: (s: Screen) => void;
}) {
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const [tab, setTab] = useState<'details' | 'activity' | 'tokens' | 'members'>('details');
  const [target, setSelected] = useState<CabinetChat | null>(null);
  const selectedId = target?.chatId;
  const watch = useCabinetWatch(client, 'owner', target ?? undefined, (e) => {
    if (e.reason === 'stale_request') {
      setSelected(null);
      refresh();
    } else access(e.reason === 'sign_in_required' ? (client.mini ? 'reopen' : 'signin') : 'denied');
  });
  const stamp = selectedId ? watch.changes?.settings : watch.changes?.list;
  const read = useLiveRead<CabinetChats>(
    'owner-chats',
    watch.changes === null ? undefined : (stamp ?? '') + '/' + reload,
    async (_, signal) => {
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
  const openedFrom = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!selectedId && openedFrom.current) {
      openedFrom.current.focus();
      openedFrom.current = null;
    }
  }, [selectedId]);
  return (
    <LiveChanges.Provider value={watch.changes}>
      <section
        className="workspace"
        aria-labelledby={selected ? 'chat-detail-title' : 'chats-title'}
      >
        <div className="workspace-heading" hidden={!!selected}>
          <div>
            <Typography component="h1" variant="h4" id="chats-title">
              Диалоги
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Активность за сегодня · UTC
            </Typography>
            <LiveStatus status={watch.status} />
          </div>
          <Button variant="outlined" onClick={() => setReload((n) => n + 1)}>
            Обновить
          </Button>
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
              {result.chats.map((chat) => (
                <Card component="li" variant="outlined" key={chat.chatId + '/' + chat.generation}>
                  <CardActionArea
                    className="chat-row"
                    aria-pressed={selected?.chatId === chat.chatId}
                    onClick={(event) => {
                      openedFrom.current = event.currentTarget;
                      setTab('details');
                      setSelected(chat);
                    }}
                  >
                    <span className="chat-row-identity">
                      <Typography component="strong" variant="subtitle1" sx={{ fontWeight: 600 }}>
                        {chat.title ?? chat.chatId}
                      </Typography>
                      <Typography component="span" variant="body2" color="text.secondary">
                        VK · {chat.kind === 'group' ? 'Групповая беседа' : 'Личный диалог'}
                        {chat.mode ? ' · ' + modes[chat.mode] : ''}
                      </Typography>
                    </span>
                    <Chip
                      component="span"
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
                  <CardActionArea
                    className="counts-link"
                    aria-label={'Активность за сегодня · ' + (chat.title ?? chat.chatId)}
                    onClick={(event) => {
                      openedFrom.current = event.currentTarget;
                      setTab('activity');
                      setSelected(chat);
                    }}
                  >
                    <span className="chat-counts">
                      {chat.todayMessages !== undefined && (
                        <span>
                          Сообщений в журнале{' '}
                          <b>
                            <LiveValue>{chat.todayMessages.toLocaleString('ru-RU')}</LiveValue>
                          </b>
                        </span>
                      )}
                      <span>
                        С картинками{' '}
                        <b>
                          <LiveValue>
                            {chat.startedAt === null || chat.startedAt > result.through
                              ? 'Нет данных'
                              : chat.images}
                          </LiveValue>
                        </b>
                      </span>
                      <span>
                        С веб-поиском{' '}
                        <b>
                          <LiveValue>
                            {chat.startedAt === null || chat.startedAt > result.through
                              ? 'Нет данных'
                              : chat.web}
                          </LiveValue>
                        </b>
                      </span>
                    </span>
                    {chat.startedAt !== null &&
                      chat.startedAt > result.day &&
                      chat.startedAt <= result.through && (
                        <small>Данные с {utcTime(chat.startedAt)} UTC</small>
                      )}
                  </CardActionArea>
                </Card>
              ))}
            </List>
            {selected && (
              <SectionErrorBoundary
                section="карточку диалога"
                key={selected.chatId}
                resetKey={selected.generation + '/' + tab}
                navigation={<Button onClick={() => setSelected(null)}>К списку диалогов</Button>}
              >
                <ChatDetails
                  chat={selected}
                  tab={tab}
                  setTab={setTab}
                  client={client}
                  liveStatus={watch.status}
                  refresh={refresh}
                  back={() => setSelected(null)}
                />
              </SectionErrorBoundary>
            )}
          </div>
        )}
      </section>
    </LiveChanges.Provider>
  );
}
