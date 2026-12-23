import { CabinetSession } from '../../app/CabinetNavigation';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { CabinetClient } from '../../shared/api';
import { useLiveStamp } from '../../shared/live/LiveChanges';
import { ControlPanel } from '../../chats/ControlPanel';
import { canLeaveControls } from '../../chats/controls/navigation';
import { useOverlayBack } from '../../shared/useOverlayBack';
const SelectMember = createContext<((id: string) => void) | null>(null);
export function MemberAccessButton({ user, name }: { user: string; name: string }) {
  const select = useContext(SelectMember);
  if (!select) return null;
  return (
    <Button
      size="small"
      aria-label={'Права и ограничения · ' + name + ' · ' + user}
      onClick={() => select(user)}
    >
      Права
    </Button>
  );
}
export function MemberAccess({
  chat,
  client,
  view,
  children,
  deny,
}: {
  chat: CabinetTarget & { title?: string | null };
  client: CabinetClient;
  view: 'local' | 'owner';
  children: ReactNode;
  deny: (message: string) => void;
}) {
  const card = useContext(CabinetSession)?.member;
  const [target, select] = useState<string>();
  const stamp = useLiveStamp('settings');
  function close() {
    if (!canLeaveControls()) return false;
    select(undefined);
    return true;
  }
  useOverlayBack(target !== undefined, close);
  return (
    <SelectMember.Provider value={select}>
      {children}
      <Dialog
        className="participant-dialog"
        open={target !== undefined}
        onClose={close}
        maxWidth="sm"
        fullWidth
        aria-labelledby="rights-title"
      >
        <DialogTitle id="rights-title">Права и ограничения</DialogTitle>
        <DialogContent>
          {target !== undefined && (
            <ControlPanel
              view={view}
              chat={{ ...chat, title: chat.title ?? null }}
              client={client}
              section="rights"
              initialMember={target}
              stamp={stamp ?? ''}
              denied={() => {
                select(undefined);
                deny('Доступ к управлению беседой закрыт.');
              }}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={close}>{card ? 'К карточке участника' : 'К таблице участников'}</Button>
        </DialogActions>
      </Dialog>
    </SelectMember.Provider>
  );
}
