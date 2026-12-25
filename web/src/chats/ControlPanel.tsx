import { AccessGate } from '../shared/live/AccessGate';
import { DraftEditor, useEditorDraft } from './controls/useEditorDraft';
import { canLeaveControls } from './controls/navigation';
import type { Section } from '../shared/local-route';
import type { CabinetClient } from '../shared/api';
import { LiveChanges } from '../shared/live/LiveChanges';
import { useContext, lazy, Suspense, type ComponentProps } from 'react';
import Alert from '@mui/material/Alert';

const ChatControls = lazy(async () => ({
  default: (await import('./controls/ChatControls')).ChatControls,
}));

export function ControlPanel(props: ComponentProps<typeof ChatControls>) {
  const { view, chat } = props;
  if (useContext(LiveChanges) === null) return null;
  return (
    <div data-chat-controls={view}>
      <Suspense fallback={<Alert severity="info">Открываем управление…</Alert>}>
        <ChatControls
          key={[view, chat.chatId, chat.generation, props.section, props.initialMember].join('/')}
          {...props}
        />
      </Suspense>
    </div>
  );
}

function DraftAccess({
  client,
  watch,
  children,
  back,
}: ComponentProps<typeof AccessGate> & { client: CabinetClient }) {
  const editor = useEditorDraft(client, watch);
  return (
    <DraftEditor.Provider value={editor}>
      <AccessGate
        key={watch.changes?.settings}
        watch={watch}
        back={() => {
          if (canLeaveControls()) back?.();
        }}
      >
        {children}
      </AccessGate>
      {editor.draft && <span hidden data-unsaved="true" />}
    </DraftEditor.Provider>
  );
}

export function ChatAccess({
  section,
  ...props
}: ComponentProps<typeof DraftAccess> & { section: Section }) {
  if (section === 'passport' || section === 'polls' || section === 'reminders')
    return <DraftAccess key={section} {...props} />;
  return <AccessGate {...props} />;
}
