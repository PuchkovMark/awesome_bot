import { useLiveStamp } from '../../shared/live/LiveChanges';
import { useEffectEvent, useLayoutEffect, useState } from 'react';
import { Alert, Box, Stack } from '@mui/material';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { Editor } from '../../shared/local-route';
import { CabinetError, type CabinetClient } from '../../shared/api';
import { useLiveRead } from '../../shared/live/useLiveRead';
import { ReadWarning } from '../../shared/ui/ReadWarning';
import { CabinetErrorPage } from '../../shared/ui/CabinetErrorPage';

import { MemberRights } from './MemberRights';
import { Polls } from './Polls';
import { Pins } from './Pins';
import { ReminderList } from '../ReminderList';
import { CommandFeedback } from './CommandFeedback';
import { Memory } from './Memory';
import { Welcome } from './Welcome';
import { Passport } from './Passport';
import { Behavior } from './Behavior';
import { useControlCommand } from './useControlCommand';
export function ChatControls({
  view,
  chat,
  client,
  denied,
  section,
  initialMember,
}: {
  initialMember?: string | undefined;
  chat: CabinetTarget & { title: string | null };
  view: 'owner' | 'local';
  client: CabinetClient;
  denied: (e: CabinetError) => void;
  section: Editor;
}) {
  const { chatId, generation } = chat;
  const [reload, refresh] = useState(0);

  const retry = () => refresh((n) => n + 1);
  const command = useControlCommand(view, chat, client, retry, denied, section);
  const [lookup, checkPin] = useState<string>();
  const [closed, filter] = useState(false);
  const [pages, move] = useState<number[]>([]);
  const before = pages.at(-1) ?? null;
  const panel =
    section === 'rights'
      ? ('people' as const)
      : section === 'polls'
        ? ('polls' as const)
        : section === 'pins'
          ? ('events' as const)
          : undefined;
  const live = useLiveStamp(section === 'polls' ? 'polls' : 'memory');
  const scope = view + '/' + chatId + '/' + generation + '/' + panel;
  const [attempt, repeat] = useState(0);
  const retryPolls = () => repeat((n) => n + 1);
  const read = useLiveRead(
    panel === 'polls' ? scope + '/' + closed + '/' + before : scope,
    reload + '/' + lookup,
    async (_, signal) => ({
      live,
      lookup,
      reload,
      value: await client.detail(
        {
          operation: view === 'owner' ? 'owner_controls' : 'local_controls',
          chatId,
          generation,
          ...(panel && { panel }),
          ...(panel === 'polls' && { polls: { closed, before } }),
          ...(panel === 'events' && lookup && { lookup }),
        },
        signal,
      ),
    }),
    scope,
    false,
    attempt,
  );
  const close = useEffectEvent(denied);
  // Предыдущая выборка нужна только для открытой формы. Строки и голоса зависят от страницы.
  const data = read?.data?.value ?? (panel === 'polls' ? read?.previous?.value : undefined);
  const visible = section === 'memory' || (panel === 'polls' && read?.data?.value.polls.length);
  const metrics = useLiveRead(
    read?.data?.value ?? 'inactive',
    visible && data && live !== read?.data?.live ? live : undefined,
    async (_, signal) => {
      const polls =
        section === 'memory'
          ? null
          : await Promise.all(
              (data?.polls ?? []).slice(0, 25).map(async (p) => {
                const encoded = new TextEncoder().encode(JSON.stringify([p.title, p.options]));
                const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded));
                return {
                  id: p.id,
                  signature: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join(''),
                };
              }),
            );
      return client.detail({ operation: 'panel_metrics', view, chatId, generation, polls }, signal);
    },
  );
  const error = read?.error ?? metrics?.error;
  useLayoutEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'stale_request', 'sign_in_required'].includes(error.reason)
    )
      close(error);
  }, [error]);

  if (!read || !data)
    return error ? (
      <CabinetErrorPage section="управление беседой" retry={retry} />
    ) : (
      <Alert severity="info">Получаем настройки…</Alert>
    );
  const liveData = metrics?.data;
  let stale = false;
  const polls =
    liveData && section === 'polls'
      ? data.polls.map((p, i) => {
          if (i >= 25) return p;
          const fresh = liveData.votes.find((v) => v.id === p.id);
          if (!fresh || fresh.counts.length !== p.options.length) {
            stale = true;
            return p;
          }
          return { ...p, closed: fresh.closed, counts: fresh.counts };
        })
      : data.polls;
  const editor = { data: { ...data, polls }, save: command.save(data.token) };
  return (
    <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
      <ReadWarning read={metrics} section="показатели" />
      {stale && <Alert severity="info">Опрос изменился. Обновите опросы.</Alert>}
      {panel !== 'polls' && <ReadWarning read={read} section="настройки" />}
      <CommandFeedback
        command={command}
        refreshLabel={
          'Обновить ' +
          {
            reminders: 'расписание',
            polls: 'опросы',
            pins: 'закрепления',
            welcome: 'приветствие и вопросы',
            passport: 'паспорт',
            behavior: 'настройки поведения',
            rights: 'права',
            memory: 'историю',
          }[section]
        }
        retry={panel === 'polls' ? retryPolls : retry}
        title={(chat.title ?? 'Беседа') + ' · ' + chatId}
      />
      <Box
        component="fieldset"
        disabled={command.busy || (panel !== 'polls' && !!read?.error)}
        sx={{
          p: 0,
          m: 0,
          border: 0,
          minWidth: 0,
          '&:disabled button:disabled': {
            color: 'action.disabled',
            cursor: 'not-allowed',
          },
          '&:disabled button.MuiButton-contained:disabled': {
            backgroundColor: 'action.disabledBackground',
          },
        }}
        aria-busy={command.busy}
      >
        {section === 'rights' && <MemberRights {...editor} initialMember={initialMember} />}
        {section === 'reminders' && (
          <ReminderList
            client={client}
            command={command}
            view={view}
            stamp={String(reload)}
            denied={denied}
            group={{ chat, data }}
          />
        )}
        {section === 'polls' && (
          <Polls
            receipts={command.receipts}
            {...editor}
            closed={closed}
            page={pages.length + 1}
            read={read}
            retry={retryPolls}
            onFilter={(value) => {
              filter(value);
              move([]);
            }}
            turn={(id) => move((current) => (id ? [...current, id] : current.slice(0, -1)))}
            selected={
              command.notice?.target?.kind === 'poll' ? command.notice.target.id : undefined
            }
          />
        )}
        {section === 'pins' && (
          <Pins
            chat={chatId}
            checked={lookup}
            waiting={!!lookup && (lookup !== read?.data?.lookup || read?.data?.reload !== reload)}
            lookup={(id) => {
              checkPin(id);
              retry();
            }}
            {...editor}
          />
        )}
        {section === 'memory' && (
          <Memory {...editor} current={liveData?.history ?? data.history.count} />
        )}
        {section === 'welcome' && <Welcome {...editor} />}
        {section === 'passport' && <Passport {...editor} />}
        {section === 'behavior' && <Behavior {...editor} />}
      </Box>
    </Stack>
  );
}
