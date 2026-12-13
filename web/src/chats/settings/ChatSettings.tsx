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
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useCallback, useId, useRef, useState } from 'react';
import type { CabinetChat, CabinetSettings } from '../../../../src/contracts/cabinet-bot';
import { type CabinetClient } from '../../shared/api';
import { useChatCommand } from './useChatCommand';

export function ChatSettings({
  client,
  chat,
  changed,
  reload,
}: {
  client: CabinetClient;
  chat: CabinetChat;
  changed: () => void;
  reload: number;
}) {
  const [version, setVersion] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const confirming = useRef(false);
  function closeConfirmation() {
    confirming.current = false;
    setConfirmOpen(false);
  }
  const titleId = useId();
  const refresh = useCallback(() => {
    setVersion((v) => v + 1);
    changed();
  }, [changed]);
  const cmd = useChatCommand(client, chat, refresh, 'mode');
  const stamp = useLiveStamp('settings');
  const read = useLiveRead(
    'settings/' + chat.chatId + '/' + chat.generation,
    stamp === undefined ? undefined : stamp + '/' + reload + '/' + version,
    (_, signal) =>
      client.detail<CabinetSettings>(
        { operation: 'settings', chatId: chat.chatId, generation: chat.generation },
        signal,
      ),
  );
  const data = read?.data,
    error = read?.error?.message;
  return (
    <Paper component="section" variant="outlined" className="content-card">
      <Typography component="h2" variant="h6">
        Работа бота
      </Typography>
      {data ? (
        <div className="control-fields">
          {data.mode !== null && (
            <TextField
              select
              size="small"
              label="Режим беседы"
              slotProps={{ select: { native: true } }}
              value={data.mode}
              disabled={!data.enabled || cmd.busy || !!cmd.pending}
              onChange={(e) =>
                void cmd.send({
                  operation: 'set_chat_mode',
                  mode: e.target.value as NonNullable<CabinetChat['mode']>,
                })
              }
            >
              <option value="silent">Молчаливый</option>
              <option value="normal">Нормальный</option>
              <option value="active">Активный</option>
            </TextField>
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
              } else void cmd.send({ operation: 'set_chat_enabled', enabled: true });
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
                    void cmd.send({ operation: 'set_chat_enabled', enabled: false });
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
      {cmd.pending && !cmd.busy && (
        <Button variant="outlined" onClick={() => void cmd.send(cmd.pending!)}>
          Повторить команду
        </Button>
      )}
    </Paper>
  );
}
