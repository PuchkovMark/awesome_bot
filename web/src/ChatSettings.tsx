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
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  CabinetChat,
  CabinetChange,
  CabinetSettings,
  CommandProgress,
} from '../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from './api';
type ChangeInput<T> = T extends CabinetChange
  ? Omit<T, 'requestId' | 'chatId' | 'generation'>
  : never;
export function useChatCommand(
  client: CabinetClient,
  chat: CabinetChat,
  refresh: () => void,
  section: string,
) {
  const slot = 'cabinet-command/' + section + '/' + chat.chatId + '/' + chat.generation;
  const [pending, setPending] = useState<CabinetChange | null>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(slot) ?? 'null');
    } catch {
      return null;
    }
  });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const forget = useCallback(() => {
    sessionStorage.removeItem(slot);
    setPending(null);
  }, [slot]);
  useEffect(() => {
    if (!pending || busy) return;
    let active = true;
    const check = async () => {
      try {
        const state = await client.detail<CommandProgress>({
          operation: 'command_status',
          requestId: pending.requestId,
          chatId: chat.chatId,
          generation: chat.generation,
        });
        if (!active) return;
        if (state.state === 'done') {
          forget();
          setMessage('Изменение сохранено.');
          refresh();
        } else setMessage('Результат требует проверки. Можно повторить ту же команду.');
      } catch (error) {
        if (!active) return;
        if (
          error instanceof CabinetError &&
          ['stale_request', 'forbidden', 'invalid_request'].includes(error.reason)
        ) {
          forget();
          setMessage(error.message);
          refresh();
        } else setMessage('Результат требует проверки. Ждём связи с ботом.');
      }
    };
    void check();
    const timer = setInterval(() => void check(), 4500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [pending, busy, client, chat.chatId, chat.generation, forget, refresh]);
  async function send(change: ChangeInput<CabinetChange>) {
    if (busy) return;
    const query = pending ?? {
      ...change,
      requestId: crypto.randomUUID(),
      chatId: chat.chatId,
      generation: chat.generation,
    };
    setBusy(true);
    setMessage('Отправляем команду…');
    sessionStorage.setItem(slot, JSON.stringify(query));
    setPending(query);
    try {
      await client.detail(query);
      forget();
      setMessage('Изменение сохранено.');
      refresh();
    } catch (error) {
      if (
        error instanceof CabinetError &&
        ['not_sent', 'stale_request', 'forbidden', 'invalid_request'].includes(error.reason)
      ) {
        forget();
        setMessage(error.message);
      } else setMessage('Результат требует проверки.');
    } finally {
      setBusy(false);
    }
  }
  return { send, pending, busy, message };
}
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
  const [data, setData] = useState<CabinetSettings | null>(null);
  const [error, setError] = useState('');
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
  useEffect(() => {
    let current = true;
    void client
      .detail<CabinetSettings>({
        operation: 'settings',
        chatId: chat.chatId,
        generation: chat.generation,
      })
      .then((value) => {
        if (current) {
          setData(value);
          setError('');
        }
      })
      .catch((err: Error) => {
        if (current) {
          setData(null);
          setError(err.message);
        }
      });
    return () => {
      current = false;
    };
  }, [client, chat.chatId, chat.generation, reload, version]);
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
