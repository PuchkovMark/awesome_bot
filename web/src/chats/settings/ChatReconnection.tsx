import { useOverlayBack } from '../../shared/useOverlayBack';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { useEffect, useId, useState } from 'react';
import {
  pauseReasons,
  type CabinetChat,
  type ResetCard,
} from '../../../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from '../../shared/api';
import type { useChatCommand } from './useChatCommand';
import type { useResetReceipt } from './useResetReceipt';
import { clearRequest, saveRequest, type ResetTicket } from './resetStorage';

interface Props {
  chat: CabinetChat;
  client: CabinetClient;
}
type Command = ReturnType<typeof useChatCommand>;
const cannotSave = 'Браузер не разрешает сохранить данные операции. Сброс не отправлен.';

export function ChatReconnection({
  receipt,
  command,
  chat,
  client,
  refresh,
}: Props & { command: Command; refresh: () => void; receipt: ReturnType<typeof useResetReceipt> }) {
  const { entry, notice, reload, decide } = receipt;
  return (
    <Paper component="section" variant="outlined" className="content-card">
      <Typography component="h2" variant="h6">
        Подключение на паузе
      </Typography>
      {chat.reason && <p>{pauseReasons[chat.reason]}</p>}
      {entry.kind === 'ready' ? (
        <ResetForm
          client={client}
          chat={chat}
          command={command}
          saved={entry.requestId}
          decide={decide}
          reload={reload}
        />
      ) : (
        <>
          <Alert
            role="status"
            severity={entry.kind === 'blocked' || entry.kind === 'invalid' ? 'warning' : 'info'}
          >
            {notice}
          </Alert>
          {entry.kind === 'finished' ? (
            <Button
              onClick={() => {
                reload();
                refresh();
              }}
            >
              Обновить список
            </Button>
          ) : (
            (entry.kind === 'blocked' || entry.kind === 'invalid') && (
              <Button onClick={reload}>Проверить состояние</Button>
            )
          )}
        </>
      )}
      {command.message && (
        <Alert role="status" severity="info">
          {command.message}
        </Alert>
      )}
    </Paper>
  );
}

function ResetForm({
  chat,
  client,
  command,
  saved,
  decide,
  reload,
}: Props & {
  command: Command;
  saved: string | null;
  decide: (ticket: ResetTicket, confirm: boolean) => boolean;
  reload: () => void;
}) {
  const { chatId, generation, revision } = chat;
  const [requestId, setId] = useState(saved);
  const [card, setCard] = useState<ResetCard>();
  const [notice, setNotice] = useState('');
  const [again, repeat] = useState(0);
  const [hidden, hide] = useState(false);
  const titleId = useId();
  useOverlayBack(!!requestId && !hidden && card?.state === 'shown', () => hide(true));
  useEffect(() => {
    if (!requestId) return;
    const controller = new AbortController(),
      { signal } = controller;
    const target = { chatId, generation, revision, requestId };
    async function prepare() {
      const result = await client.detail({ ...target, operation: 'prepare_reset' }, signal);
      if (signal.aborted) return;
      const next =
        result.state === 'prepared'
          ? await client.detail(
              { ...target, operation: 'show_reset', ticket: result.ticket },
              signal,
            )
          : result;
      if (signal.aborted) return;
      setCard(next);
      setNotice('');
    }
    prepare().catch((error: unknown) => {
      if (signal.aborted) return;
      if (error instanceof CabinetError && error.reason === 'stale_request') {
        if (clearRequest(target, requestId)) setId(null);
      }
      setNotice(
        error instanceof CabinetError ? error.message : 'Не удалось проверить состояние сброса.',
      );
    });
    return () => controller.abort();
  }, [client, chatId, generation, revision, requestId, again]);
  function start() {
    const id = crypto.randomUUID();
    if (!saveRequest(chat, id)) {
      setNotice(cannotSave);
      return;
    }
    setNotice('');
    setId(id);
  }
  function answer(confirm: boolean) {
    if (!requestId || card?.state !== 'shown') return;
    if (!decide({ chatId, generation, revision, requestId, ticket: card.ticket }, confirm))
      setNotice(cannotSave);
  }
  if (!requestId)
    return (
      <>
        <div className="control-fields">
          <Button
            variant="outlined"
            disabled={command.busy || (!!command.pending && !command.retry)}
            onClick={() => command.send({ operation: 'continue_chat', revision })}
          >
            {command.retry ? 'Повторить продолжение' : 'Продолжить'}
          </Button>
          <Button variant="outlined" disabled={!!command.pending || command.busy} onClick={start}>
            Начать заново
          </Button>
        </div>
        {notice && <Alert severity="warning">{notice}</Alert>}
      </>
    );
  if (card?.state === 'confirmed' || card?.state === 'cancelled')
    return (
      <>
        <Alert role="status" severity="info">
          {card.state === 'confirmed'
            ? 'Создание нового подключения подтверждено.'
            : 'Сброс отменён.'}
        </Alert>
        <Button
          onClick={() => {
            if (clearRequest(chat, requestId)) reload();
          }}
        >
          Обновить список
        </Button>
      </>
    );
  if (!card || hidden || card.state !== 'shown')
    return (
      <>
        {hidden && <Alert severity="info">Сброс не подтверждён.</Alert>}
        {notice && <Alert severity="warning">{notice}</Alert>}
        <Button
          onClick={() => {
            if (hidden) hide(false);
            else repeat((v) => v + 1);
          }}
        >
          {hidden ? 'Вернуться к решению' : 'Проверить состояние'}
        </Button>
        {hidden && card?.state === 'shown' && (
          <Button onClick={() => answer(false)}>Отменить сброс</Button>
        )}
      </>
    );
  return (
    <Dialog
      open
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={titleId + '-description'}
      onClose={() => hide(true)}
    >
      <DialogTitle id={titleId}>Начать беседу заново?</DialogTitle>
      <DialogContent>
        <Typography sx={{ fontWeight: 600 }}>
          {chat.title ?? chatId} · {chatId} · поколение {generation}
        </Typography>
        <DialogContentText id={titleId + '-description'}>
          Сброс удалит историю, профили, настройки и аналитику этого поколения, включая картинки,
          веб-поиск и токены. Бот начнёт новое подключение.
        </DialogContentText>
        {notice && <Alert severity="warning">{notice}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button autoFocus onClick={() => hide(true)}>
          Вернуться к беседе
        </Button>
        <Button onClick={() => answer(false)}>Отменить сброс</Button>
        <Button color="error" variant="contained" onClick={() => answer(true)}>
          Подтвердить сброс
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function ResetReceipt({ receipt }: { receipt: ReturnType<typeof useResetReceipt> }) {
  const { entry, notice, reload } = receipt;
  return notice ? (
    <Alert role="status" severity="info">
      {notice}
      {entry.kind === 'blocked' && <Button onClick={reload}>Проверить состояние</Button>}
    </Alert>
  ) : null;
}
