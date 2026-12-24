import { useState } from 'react';
import { Stack, Box } from '@mui/material';
import { CabinetNavigation } from '../app/CabinetNavigation';
import { useCabinetWatch } from '../shared/live/useCabinetWatch';
import { LiveStatus } from '../shared/live/LiveStatus';
import type { CabinetClient, CabinetError } from '../shared/api';
import type { View } from '../shared/local-route';
import { useControlCommand } from './controls/useControlCommand';
import { CommandFeedback } from './controls/CommandFeedback';
import { ReminderList } from './ReminderList';
export function MyReminders({
  client,
  view,
  denied,
}: {
  client: CabinetClient;
  view: View;
  denied: (e: CabinetError) => void;
}) {
  const watch = useCabinetWatch(client, view, undefined, denied, 'mine');
  const [revision, bump] = useState(0);
  const retry = () => bump((n) => n + 1);
  const command = useControlCommand(view, undefined, client, retry, denied);
  return (
    <CabinetNavigation view={view} personal status={<LiveStatus status={watch.status} />}>
      <Stack spacing={2}>
        <CommandFeedback
          refreshLabel="Обновить расписание"
          title="Мои напоминания"
          command={command}
          retry={retry}
        />
        <Box
          component="fieldset"
          disabled={command.busy || !!command.pending}
          sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}
        >
          <ReminderList
            client={client}
            view={view}
            denied={denied}
            command={command}
            stamp={String(revision)}
          />
        </Box>
      </Stack>
    </CabinetNavigation>
  );
}
