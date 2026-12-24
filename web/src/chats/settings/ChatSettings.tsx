import { ReadWarning } from '../../shared/ui/ReadWarning';
import { useLiveRead } from '../../shared/live/useLiveRead';
import { useLiveStamp } from '../../shared/live/LiveChanges';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Paper from '@mui/material/Paper';
import { useOverlayBack } from '../../shared/useOverlayBack';
import Typography from '@mui/material/Typography';
import { useId, useRef, useState } from 'react';
import type { CabinetChat } from '../../../../src/contracts/cabinet-bot';
import { type CabinetClient } from '../../shared/api';
import type { useChatCommand } from './useChatCommand';

export function ChatSettings({
  client,
  cmd,
  chat,
  reload,
  behavior,
}: {
  behavior: () => void;
  client: CabinetClient;
  cmd: ReturnType<typeof useChatCommand>;
  chat: CabinetChat;
  reload: number;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const confirming = useRef(false);
  function closeConfirmation() {
    confirming.current = false;
    setConfirmOpen(false);
  }
  useOverlayBack(confirmOpen, closeConfirmation);
  const titleId = useId();
  const stamp = useLiveStamp('settings');
  const read = useLiveRead(
    'settings/' + chat.chatId + '/' + chat.generation,
    stamp === undefined ? undefined : stamp + '/' + reload,
    (_, signal) =>
      client.detail(
        { operation: 'settings', chatId: chat.chatId, generation: chat.generation },
        signal,
      ),
  );
  const data = read?.data,
    error = read?.error?.message;
  return (
    <Paper component="section" variant="outlined" className="content-card">
      <Typography component="h2" variant="h6">
        {chat.enabled ? 'Бот включён' : 'Бот выключен'}
      </Typography>
      <ReadWarning read={read} section="настройки" />
      {data ? (
        <div className="control-fields connection-fields">
          {data.mode !== null && (
            <div>
              <p>
                Режим беседы ·{' '}
                {{ silent: 'Молчаливый', normal: 'Нормальный', active: 'Активный' }[data.mode]}
              </p>
              {data.enabled ? (
                <Button variant="outlined" onClick={behavior}>
                  Поведение Пенька
                </Button>
              ) : (
                <p>Чтобы изменить режим, включите бота.</p>
              )}
            </div>
          )}
          <Button
            type="button"
            variant="outlined"
            aria-haspopup={data.enabled ? 'dialog' : undefined}
            disabled={cmd.busy || !!cmd.pending}
            onClick={() => {
              if (data.enabled) {
                confirming.current = true;
                setConfirmOpen(true);
              } else cmd.send({ operation: 'set_chat_enabled', enabled: true });
            }}
          >
            {data.enabled ? 'Выключить бота' : 'Включить бота'}
          </Button>
          {data.enabled && (
            <Dialog
              open={confirmOpen}
              onClose={closeConfirmation}
              maxWidth="xs"
              fullWidth
              aria-labelledby={titleId}
              aria-describedby={titleId + '-description'}
            >
              <DialogTitle id={titleId}>Выключить бота?</DialogTitle>
              <DialogContent>
                <DialogContentText id={titleId + '-description'}>
                  В диалоге «{chat.title ?? chat.chatId}» бот перестанет отвечать и записывать новые
                  сообщения в журнал. Его можно включить снова.
                </DialogContentText>
              </DialogContent>
              <DialogActions>
                <Button autoFocus onClick={closeConfirmation}>
                  Отмена
                </Button>
                <Button
                  color="error"
                  variant="contained"
                  disabled={cmd.busy || !!cmd.pending}
                  onClick={() => {
                    if (!confirming.current) return;
                    closeConfirmation();
                    cmd.send({ operation: 'set_chat_enabled', enabled: false });
                  }}
                >
                  Выключить
                </Button>
              </DialogActions>
            </Dialog>
          )}
        </div>
      ) : (
        <p>{error || 'Загружаем настройки…'}</p>
      )}
      {cmd.message && (
        <Alert severity="info" role="status">
          {cmd.message}
        </Alert>
      )}
      {cmd.pending && cmd.retry && !cmd.busy && (
        <Button variant="outlined" onClick={() => cmd.send(cmd.pending!)}>
          Повторить команду
        </Button>
      )}
    </Paper>
  );
}
