import { lazy, Suspense, type ComponentProps } from 'react';
import Alert from '@mui/material/Alert';

const ChatControls = lazy(async () => ({
  default: (await import('./controls/ChatControls')).ChatControls,
}));

export function ControlPanel(props: ComponentProps<typeof ChatControls>) {
  const { view, chat } = props;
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
