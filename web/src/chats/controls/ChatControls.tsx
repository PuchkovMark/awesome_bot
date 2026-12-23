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
  stamp,
  section,
  initialMember,
}: {
  initialMember?: string | undefined;
  chat: CabinetTarget & { title: string | null };
  view: 'owner' | 'local';
  client: CabinetClient;
  denied: (e: CabinetError) => void;
  stamp: string;
  section: Editor;
}) {
  const { chatId, generation } = chat;
  const [reload, refresh] = useState(0);

  const retry = () => refresh((n) => n + 1);
  const command = useControlCommand(view, chat, client, retry, denied);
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
  const read = useLiveRead(
    view + '/' + chatId + '/' + generation + '/' + panel,
    stamp + '/' + reload + '/' + lookup + '/' + before + '/' + closed,
    async (_, signal) => ({
      lookup,
      before,
      closed,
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
  );
  const close = useEffectEvent(denied);
  const error = read?.error;
  useLayoutEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'stale_request', 'sign_in_required'].includes(error.reason)
    )
      close(error);
  }, [error]);
  const data = read?.data?.value;

  if (!data)
    return error ? (
      <CabinetErrorPage section="управление беседой" retry={retry} />
    ) : (
      <Alert severity="info">Получаем настройки…</Alert>
    );
  const editor = { data, save: command.save(data.token) };
  return (
    <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
      <ReadWarning read={read} section="настройки" />
      <CommandFeedback
        command={command}
        retry={retry}
        title={(chat.title ?? 'Беседа') + ' · ' + chatId}
      />
      <Box
        component="fieldset"
        disabled={command.busy || !!read?.error || !!command.pending}
        sx={{ p: 0, m: 0, border: 0, minWidth: 0 }}
        aria-busy={command.busy}
      >
        {section === 'rights' && <MemberRights {...editor} initialMember={initialMember} />}
        {section === 'reminders' && (
          <ReminderList
            client={client}
            command={command}
            view={view}
            stamp={stamp + '/' + reload}
            denied={denied}
            group={{ chat, data }}
          />
        )}
        {section === 'polls' && (
          <Polls
            {...editor}
            closed={closed}
            previous={pages.length > 0}
            loading={closed !== read?.data?.closed || before !== read?.data?.before}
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
        {section === 'memory' && <Memory {...editor} />}
        {section === 'welcome' && <Welcome {...editor} />}
        {section === 'passport' && <Passport {...editor} />}
        {section === 'behavior' && <Behavior {...editor} />}
      </Box>
    </Stack>
  );
}
