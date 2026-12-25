import { LiveChanges } from '../../shared/live/LiveChanges';
import { CabinetSession } from '../../app/CabinetNavigation';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { CabinetClient, CabinetError } from '../../shared/api';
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
  deny: (error: CabinetError) => void;
}) {
  const live = useContext(LiveChanges);
  const card = useContext(CabinetSession)?.member;
  const [choice, select] = useState<{ user: string; settings: string | undefined }>();
  const target = choice?.settings === live?.settings ? choice?.user : undefined;
  function close() {
    if (!canLeaveControls()) return false;
    select(undefined);
    return true;
  }
  useOverlayBack(target !== undefined, close);
  const allowed = live !== null && live.canManage !== false;
  return (
    <SelectMember.Provider
      value={allowed ? (user) => select({ user, settings: live.settings }) : null}
    >
      {children}
      <Dialog
        className="participant-dialog"
        open={allowed && target !== undefined}
        onClose={close}
        maxWidth="sm"
        fullWidth
        aria-labelledby="rights-title"
      >
        <DialogTitle id="rights-title">Права и ограничения</DialogTitle>
        <DialogContent>
          {allowed && target !== undefined && (
            <ControlPanel
              view={view}
              chat={{ ...chat, title: chat.title ?? null }}
              client={client}
              section="rights"
              initialMember={target}
              denied={(error) => {
                select(undefined);
                deny(error);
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
