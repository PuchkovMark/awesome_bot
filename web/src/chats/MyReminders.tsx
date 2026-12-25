import { AccessGate } from '../shared/live/AccessGate';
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
type Props = {
  client: CabinetClient;
  view: View;
  denied: (e: CabinetError) => void;
};
export function MyReminders({ client, view, denied }: Props) {
  const watch = useCabinetWatch(client, view, undefined, denied, 'mine');
  return (
    <CabinetNavigation view={view} personal status={<LiveStatus status={watch.status} />}>
      <AccessGate watch={watch}>
        {watch.changes && <Schedule client={client} view={view} denied={denied} />}
      </AccessGate>
    </CabinetNavigation>
  );
}
function Schedule({ client, view, denied }: Props) {
  const [revision, bump] = useState(0);
  const retry = () => bump((n) => n + 1);
  const command = useControlCommand(view, undefined, client, retry, denied, 'mine');
  return (
    <Stack spacing={2}>
      <CommandFeedback
        refreshLabel="Обновить расписание"
        title="Мои напоминания"
        command={command}
        retry={retry}
      />
      <Box component="fieldset" disabled={command.busy} sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}>
        <ReminderList
          client={client}
          view={view}
          denied={denied}
          command={command}
          stamp={String(revision)}
        />
      </Box>
    </Stack>
  );
}
