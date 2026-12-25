import { useChatList } from './useChatList';
import { ChatOverview } from '../reports/ChatOverview';
import { ReadWarning } from '../shared/ui/ReadWarning';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import { CabinetNavigation } from '../app/CabinetNavigation';
import { isEditor, type LocalRoute } from '../shared/local-route';
import TextField from '@mui/material/TextField';
import { SectionErrorBoundary } from '../shared/ui/SectionErrorBoundary';
import { CabinetErrorPage } from '../shared/ui/CabinetErrorPage';
import { SelectedReport } from '../reports/ChatReports';
import { ConversationActivity } from '../reports/ConversationActivity';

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

import type { ChatId } from '../../../src/contracts/identifiers';

import { LiveValue } from '../shared/ui/LiveValue';

import { ChatParticipants } from '../reports/participants/ChatParticipants';

import { ControlPanel, ChatAccess } from './ControlPanel';
import { canLeaveControls } from './controls/navigation';

const roleNames = { creator: 'Создатель беседы', admin: 'Администратор Пенька' };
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
  const [tab, setTab] = useState<LocalRoute['section']>('overview');

  const selected = navigate ? route : picked;
  const section = route?.section ?? tab;
  const [notice, setNotice] = useState('');
  const [search, find] = useState('');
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
  const watch = useCabinetWatch(client, 'local', selected, denied, selected ? section : 'list');
  const listStamp =
    watch.changes === null
      ? undefined
      : ((selected ? watch.changes.settings : watch.changes.list) ?? '');
  const read = useChatList<MemberChatList>(
    'local-chats/' + rightsRevision + '/' + (after ?? '') + '/' + !!search.trim(),
    listStamp,
    reload,
    async (signal) => {
      const first = await client.detail(
        { operation: 'member_chats', ...(after && { after }) },
        signal,
      );
      if (!search.trim()) return first;
      const chats = [...first.chats];
      let cursor = first.next;
      while (cursor && !signal.aborted) {
        const next = await client.detail({ operation: 'member_chats', after: cursor }, signal);
        if (next.next && next.next <= cursor) throw Error('Повтор страницы');
        chats.push(...next.chats);
        cursor = next.next;
      }
      return { ...first, chats, next: null };
    },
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
    navigate?.();
    setNotice('');
    setReload((n) => n + 1);
  }
  const matches =
    data?.chats.filter((c) =>
      (c.chatId + ' ' + (c.title ?? ''))
        .toLocaleLowerCase('ru')
        .includes(search.trim().toLocaleLowerCase('ru')),
    ) ?? [];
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

  if (!current && watch.access !== 'open')
    return <ChatAccess section={section} client={client} watch={watch} back={back} />;
  if (selected && !current)
    return (
      <CabinetNavigation view="local" status={<LiveStatus status={watch.status} />}>
        <Paper component="section" className="content-card">
          <Button
            onClick={() => {
              if (canLeaveControls()) back();
            }}
          >
            К списку моих бесед
          </Button>
          {cardError && !rejected ? (
            <CabinetErrorPage section="карточку беседы" retry={() => setRetryCard((v) => v + 1)} />
          ) : (
            <Alert severity="info">
              {rejected ? 'Доступ к этой беседе закрыт.' : 'Открываем беседу…'}
            </Alert>
          )}
        </Paper>
      </CabinetNavigation>
    );
  if (selected && current)
    return (
      <ChatAccess section={section} client={client} watch={watch} back={back}>
        <LiveChanges.Provider value={watch.changes}>
          <CabinetNavigation
            key={targetKey + '/' + current.role}
            view="local"
            place={{
              view: 'local',
              title: current.title ?? current.chatId,
              role: roleNames[current.role],
              back,
              section,
              choose: (value) => {
                setTab(value);
                navigate?.({
                  chatId: selected.chatId,
                  generation: selected.generation,
                  section: value,
                });
              },
            }}
            status={<LiveStatus status={watch.status} />}
          >
            <ReadWarning read={read} section="список бесед" />
            <ReadWarning read={address} section="карточку беседы" />
            <SectionErrorBoundary
              key={targetKey + '/' + section}
              section={
                isEditor(section) || section === 'controls'
                  ? 'управление беседой'
                  : section === 'members'
                    ? 'список участников'
                    : section === 'tokens'
                      ? 'отчёт о расходе токенов'
                      : 'отчёт об активности'
              }
            >
              {isEditor(section) || section === 'controls' ? (
                <ControlPanel
                  section={section === 'controls' ? 'welcome' : section}
                  view="local"
                  chat={current}
                  client={client}
                  denied={denied}
                />
              ) : section === 'overview' ? (
                <ChatOverview client={client} chat={current} view="local" denied={denied} />
              ) : section === 'conversation' ? (
                <ConversationActivity client={client} chat={current} view="local" denied={denied} />
              ) : section === 'members' ? (
                <ChatParticipants
                  onDenied={denied}
                  key={targetKey}
                  client={client}
                  chat={current}
                  view="local"
                />
              ) : (
                <SelectedReport
                  view="local"
                  onDenied={denied}
                  chat={selected}
                  client={client}
                  kind={section}
                />
              )}
            </SectionErrorBoundary>
          </CabinetNavigation>
        </LiveChanges.Provider>
      </ChatAccess>
    );
  return (
    <CabinetNavigation view="local">
      <section className="workspace local-list" aria-labelledby="local-list-title">
        {notice && <Alert severity="warning">{notice}</Alert>}
        <div className="workspace-heading">
          <div>
            <LiveStatus status={watch.status} />
          </div>
          <Button variant="outlined" onClick={() => setReload((n) => n + 1)}>
            Обновить список
          </Button>
        </div>
        <TextField
          label="Поиск по названию или ID"
          type="search"
          size="small"
          value={search}
          onChange={(e) => {
            find(e.target.value);
            setCursors([]);
          }}
        />
        <ReadWarning read={read} section="список бесед" />
        {!data && read?.error && !accessError ? (
          <CabinetErrorPage section="список бесед" retry={() => setReload((n) => n + 1)} />
        ) : !data ? (
          <Alert severity="info" role="status">
            {accessError ? 'Доступ к этим данным закрыт.' : 'Загружаем беседы…'}
          </Alert>
        ) : (
          <>
            {matches.length ? (
              <Paper variant="outlined" className="local-list-surface">
                <List ref={list} disablePadding aria-label="Доступные беседы">
                  {matches.map((c) => (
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
                          setTab('overview');

                          setSelected(c);
                          navigate?.({
                            chatId: c.chatId,
                            generation: c.generation,
                            section: 'overview',
                          });
                        }}
                      >
                        <span className="chat-row-identity">
                          <Typography
                            variant="subtitle1"
                            component="strong"
                            sx={{ fontWeight: 600 }}
                          >
                            {c.title ?? c.chatId}
                          </Typography>
                          <Typography
                            variant="body2"
                            component="span"
                            color="text.secondary"
                            id={'role-' + c.chatId}
                          >
                            {roleNames[c.role]}
                            {c.title && ' · ' + c.chatId}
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
                {search.trim()
                  ? 'Бесед с таким названием или ID нет.'
                  : 'Нет бесед с действующими локальными правами.'}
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
    </CabinetNavigation>
  );
}
