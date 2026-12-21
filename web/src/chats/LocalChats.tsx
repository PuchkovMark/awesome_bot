import { ReadWarning } from '../shared/ui/ReadWarning';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import { SectionErrorBoundary } from '../shared/ui/SectionErrorBoundary';
import { CabinetErrorPage } from '../shared/ui/CabinetErrorPage';
import { ChatReports } from '../reports/ChatReports';
import type { LocalRoute } from '../shared/local-route';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';

import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { LiveChanges } from '../shared/live/LiveChanges';
import { LiveStatus } from '../shared/live/LiveStatus';
import { useCabinetWatch } from '../shared/live/useCabinetWatch';
import { useLiveRead } from '../shared/live/useLiveRead';

import { CabinetError, type CabinetClient, type Screen } from '../shared/api';
import type { MemberChatList } from '../../../src/contracts/cabinet-participants';

import type { CabinetPeriod } from '../../../src/contracts/cabinet-reports';
import type { ChatId } from '../../../src/contracts/identifiers';

import { LiveValue } from '../shared/ui/LiveValue';

import { ChatParticipants } from '../reports/participants/ChatParticipants';

const roleNames = { creator: 'Создатель беседы', admin: 'Администратор бота' };
export function LocalChats({
  client,
  access,
  route,
  navigate,
}: {
  client: CabinetClient;
  access?: (screen: Screen) => void;
  route?: LocalRoute | undefined;
  navigate?: (next?: LocalRoute, replace?: boolean) => void;
}) {
  const [picked, setSelected] = useState<MemberChatList['chats'][number]>();
  const [tab, setTab] = useState<LocalRoute['section']>('members');
  const [period, setPeriod] = useState<CabinetPeriod>('today');
  const selected = navigate ? route : picked;
  const section = route?.section ?? tab;
  const [notice, setNotice] = useState('');
  const [cursors, setCursors] = useState<ChatId[]>([]);
  const after = cursors.at(-1);
  const [reload, setReload] = useState(0);
  const [rightsRevision, resetRights] = useState(0);
  function denied(e: CabinetError) {
    if (e.reason === 'sign_in_required') access?.(client.mini ? 'reopen' : 'signin');
    else {
      setSelected(undefined);
      navigate?.(undefined, true);
      setNotice('Доступ к этой беседе закрыт.');
      resetRights((n) => n + 1);
    }
  }
  const watch = useCabinetWatch(client, 'local', selected, denied);
  const listStamp =
    watch.changes === null
      ? undefined
      : ((selected ? watch.changes.settings : watch.changes.list) ?? '') + '/' + reload;
  const read = useLiveRead(
    'local-chats/' + rightsRevision + '/' + (after ?? ''),
    listStamp,
    (_, signal) => client.detail({ operation: 'member_chats', ...(after && { after }) }, signal),
  );
  const data = read?.data;
  const accessError =
    read?.error instanceof CabinetError &&
    ['sign_in_required', 'forbidden', 'stale_request'].includes(read.error.reason);
  useLayoutEffect(() => {
    if (accessError && read?.error instanceof CabinetError)
      access?.(
        read.error.reason === 'sign_in_required' ? (client.mini ? 'reopen' : 'signin') : 'denied',
      );
  }, [accessError, read?.error, access, client.mini]);
  const known = data?.chats.find(
    (row) => row.chatId === selected?.chatId && row.generation === selected?.generation,
  );
  const [retryCard, setRetryCard] = useState(0);
  // Сначала используем текущую страницу. При отказе watch достаточно обычного чтения.
  const needsCard = selected && !known && !accessError && (data || read?.error);
  const targetKey = selected ? selected.chatId + '/' + selected.generation : '';
  const address = useLiveRead(
    'local-card/' + targetKey + '/' + Boolean(known),
    needsCard && watch.changes !== null
      ? (watch.changes.settings ?? '') + '/' + retryCard
      : undefined,
    async (_, signal) =>
      selected && !known
        ? (
            await client.detail(
              {
                operation: 'local_chat',
                chatId: selected.chatId,
                generation: selected.generation,
              },
              signal,
            )
          ).chat
        : undefined,
  );
  const denyCard = useEffectEvent(denied);
  const cardError = address?.error;
  const rejected =
    cardError instanceof CabinetError &&
    ['forbidden', 'stale_request', 'sign_in_required'].includes(cardError.reason);
  useLayoutEffect(() => {
    if (rejected && cardError instanceof CabinetError) denyCard(cardError);
  }, [rejected, cardError]);
  const current = accessError ? undefined : (known ?? address?.data);
  function back() {
    setSelected(undefined);
    navigate?.(undefined, true);
    setNotice('');
    setReload((n) => n + 1);
  }
  const title = useRef<HTMLHeadingElement>(null);
  const openedId = useRef<ChatId | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (selected) return;
    if (openedId.current && data) {
      const button = [...(list.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (node) => node.value === openedId.current,
      );
      button?.focus();
      if (button) openedId.current = null;
    }
  }, [selected, data]);
  useLayoutEffect(() => {
    if (current) title.current?.focus();
  }, [targetKey, current?.chatId]);
  if (selected && !current)
    return (
      <Paper component="section" className="content-card">
        <Button onClick={back}>К списку моих бесед</Button>
        {cardError && !rejected ? (
          <CabinetErrorPage section="карточку беседы" retry={() => setRetryCard((v) => v + 1)} />
        ) : (
          <Alert severity="info">
            {rejected ? 'Доступ к этой беседе закрыт.' : 'Открываем беседу…'}
          </Alert>
        )}
      </Paper>
    );
  if (selected && current)
    return (
      <LiveChanges.Provider value={watch.changes}>
        <section className="workspace local-participant-panel" aria-labelledby="local-chat-title">
          <Button size="small" onClick={back}>
            К списку моих бесед
          </Button>
          <div className="local-title">
            <Typography component="h1" variant="h4" ref={title} tabIndex={-1} id="local-chat-title">
              {current.title ?? current.chatId}
            </Typography>
            <Chip size="small" variant="outlined" color="primary" label={roleNames[current.role]} />
          </div>
          <LiveStatus status={watch.status} />
          <ReadWarning read={read} section="список бесед" />
          <ReadWarning read={address} section="карточку беседы" />
          <Tabs
            aria-label="Раздел беседы"
            value={section}
            variant="scrollable"
            scrollButtons="auto"
            allowScrollButtonsMobile
            onChange={(_, value: LocalRoute['section']) => {
              setTab(value);
              navigate?.(
                { chatId: selected.chatId, generation: selected.generation, section: value },
                true,
              );
            }}
          >
            {(
              [
                ['members', 'Участники'],
                ['activity', 'Активность'],
                ['tokens', 'Расход токенов'],
              ] as const
            ).map(([id, label]) => (
              <Tab
                key={id}
                id={'local-tab-' + id}
                aria-controls="local-tab-panel"
                value={id}
                label={label}
              />
            ))}
          </Tabs>
          <div role="tabpanel" id="local-tab-panel" aria-labelledby={'local-tab-' + section}>
            <SectionErrorBoundary
              key={targetKey + '/' + section}
              section={
                section === 'members'
                  ? 'список участников'
                  : section === 'tokens'
                    ? 'отчёт о расходе токенов'
                    : 'отчёт об активности'
              }
            >
              {section === 'members' ? (
                <ChatParticipants key={targetKey} client={client} chat={selected} view="local" />
              ) : (
                <ChatReports
                  view="local"
                  onDenied={denied}
                  chat={selected}
                  client={client}
                  kind={section}
                  period={period}
                  setPeriod={setPeriod}
                />
              )}
            </SectionErrorBoundary>
          </div>
        </section>
      </LiveChanges.Provider>
    );
  return (
    <section className="workspace local-list" aria-labelledby="local-list-title">
      {notice && <Alert severity="warning">{notice}</Alert>}
      <div className="workspace-heading">
        <div>
          <Typography component="h1" variant="h4" id="local-list-title">
            Мои беседы
          </Typography>
          <LiveStatus status={watch.status} />
        </div>
        <Button variant="outlined" onClick={() => setReload((n) => n + 1)}>
          Обновить
        </Button>
      </div>
      <ReadWarning read={read} section="список бесед" />
      {!data && read?.error && !accessError ? (
        <CabinetErrorPage section="список бесед" retry={() => setReload((n) => n + 1)} />
      ) : !data ? (
        <Alert severity="info" role="status">
          {accessError ? 'Доступ к этим данным закрыт.' : 'Загружаем беседы…'}
        </Alert>
      ) : (
        <>
          {data.chats.length ? (
            <Paper variant="outlined" className="local-list-surface">
              <List ref={list} disablePadding aria-label="Доступные беседы">
                {data.chats.map((c) => (
                  <li key={c.chatId + '/' + c.generation}>
                    <ListItemButton
                      component="button"
                      value={c.chatId}
                      className="local-group"
                      aria-label={c.title ?? c.chatId}
                      aria-describedby={'role-' + c.chatId}
                      onClick={() => {
                        openedId.current = c.chatId;
                        setNotice('');
                        setTab('members');
                        setPeriod('today');
                        setSelected(c);
                        navigate?.({
                          chatId: c.chatId,
                          generation: c.generation,
                          section: 'members',
                        });
                      }}
                    >
                      <span className="chat-row-identity">
                        <Typography variant="subtitle1" component="strong" sx={{ fontWeight: 600 }}>
                          {c.title ?? c.chatId}
                        </Typography>
                        <Typography
                          variant="body2"
                          component="span"
                          color="text.secondary"
                          id={'role-' + c.chatId}
                        >
                          {roleNames[c.role]}
                          {c.todayMessages !== undefined && (
                            <>
                              {' '}
                              · Сообщений в журнале сегодня (UTC){' '}
                              <b>
                                <LiveValue>{c.todayMessages.toLocaleString('ru-RU')}</LiveValue>
                              </b>
                            </>
                          )}
                        </Typography>
                      </span>
                      <span className="open-arrow" aria-hidden="true">
                        ›
                      </span>
                    </ListItemButton>
                  </li>
                ))}
              </List>
            </Paper>
          ) : (
            <Alert role="status" severity="info">
              Нет бесед с действующими локальными правами.
            </Alert>
          )}
          <div className="local-pager">
            {after && (
              <Button variant="outlined" onClick={() => setCursors((c) => c.slice(0, -1))}>
                Назад
              </Button>
            )}
            {data.next && (
              <Button variant="outlined" onClick={() => setCursors((c) => [...c, data.next!])}>
                Следующая страница
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
