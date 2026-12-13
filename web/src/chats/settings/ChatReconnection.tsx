import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { CabinetChat, ResetCard, ResetQuery } from '../../../../src/contracts/cabinet-bot';
import { pauseReasons } from '../../../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from '../../shared/api';
import { useChatCommand } from './useChatCommand';

export function ChatReconnection({
  chat,
  client,
  refresh,
}: {
  chat: CabinetChat;
  client: CabinetClient;
  refresh: () => void;
}) {
  const target = { chatId: chat.chatId, generation: chat.generation, revision: chat.revision };
  const slot = 'cabinet-reset/' + chat.chatId + '/' + chat.generation + '/' + chat.revision;
  const [requestId, setId] = useState(() => sessionStorage.getItem(slot) ?? '');
  const [card, setCard] = useState<ResetCard | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const answering = useRef(false);
  const titleId = useId();
  const [again, repeat] = useState(0);
  const command = useChatCommand(client, chat, refresh, 'continue');
  const problem = useCallback(
    (error: unknown) => {
      if (error instanceof CabinetError && error.reason === 'stale_request') {
        sessionStorage.removeItem(slot);
        sessionStorage.removeItem('cabinet-reset-receipt/' + chat.chatId);
        setId('');
        setCard(null);
      }
      setNotice(error instanceof Error ? error.message : 'Результат требует проверки.');
    },
    [slot, chat.chatId],
  );
  useEffect(() => {
    if (!requestId) return;
    let current = true;
    void client
      .detail<ResetCard>({
        operation: 'prepare_reset',
        chatId: chat.chatId,
        generation: chat.generation,
        revision: chat.revision,
        requestId,
      })
      .then((value) => {
        if (current) {
          setCard(value);
          setNotice('');
        }
      })
      .catch((e: Error) => {
        if (current) problem(e);
      });
    return () => {
      current = false;
    };
  }, [client, chat.chatId, chat.generation, chat.revision, requestId, again, problem]);
  const query = useCallback(
    async (
      operation: 'show_reset' | 'confirm_reset' | 'cancel_reset' | 'reset_status',
      ticket: string,
    ) => {
      return client.detail<ResetCard>({
        operation,
        requestId,
        ticket,
        chatId: chat.chatId,
        generation: chat.generation,
        revision: chat.revision,
      } satisfies ResetQuery);
    },
    [chat.chatId, chat.generation, chat.revision, client, requestId],
  );
  useEffect(() => {
    if (card?.state !== 'prepared') return;
    let current = true;
    void query('show_reset', card.ticket)
      .then((value) => {
        if (current) setCard(value);
      })
      .catch((e: Error) => {
        if (current) problem(e);
      });
    return () => {
      current = false;
    };
  }, [card, query, problem]);
  function answer(confirm: boolean) {
    submitAnswer(confirm).catch(() => {
      answering.current = false;
      setBusy(false);
      setNotice('Не удалось сохранить состояние операции. Проверьте настройки браузера.');
    });
  }
  async function submitAnswer(confirm: boolean) {
    if (!card || card.state !== 'shown' || answering.current) return;
    answering.current = true;
    setBusy(true);
    sessionStorage.setItem(
      'cabinet-reset-receipt/' + chat.chatId,
      JSON.stringify({ ...target, requestId, ticket: card.ticket }),
    );
    try {
      const next = await query(confirm ? 'confirm_reset' : 'cancel_reset', card.ticket);
      setCard(next);
      setNotice('');
    } catch (e) {
      problem(e);
    } finally {
      answering.current = false;
      setBusy(false);
    }
  }
  const done = card?.state === 'confirmed' || card?.state === 'cancelled';
  return (
    <Paper component="section" variant="outlined" className="content-card">
      <Typography component="h2" variant="h6">
        Подключение на паузе
      </Typography>
      {chat.reason && <p>{pauseReasons[chat.reason]}</p>}
      {!requestId ? (
        <div className="control-fields">
          <Button
            variant="outlined"
            disabled={command.busy}
            onClick={() => command.send({ operation: 'continue_chat', revision: target.revision })}
          >
            Продолжить
          </Button>
          <Button
            variant="outlined"
            disabled={!!command.pending || command.busy}
            onClick={() => {
              const id = crypto.randomUUID();
              sessionStorage.setItem(slot, id);
              setId(id);
            }}
          >
            Начать заново
          </Button>
        </div>
      ) : (
        <>
          {card && !done && (
            <Dialog
              open
              maxWidth="xs"
              fullWidth
              aria-labelledby={titleId}
              aria-describedby={titleId + '-description'}
              onClose={() => answer(false)}
            >
              <DialogTitle id={titleId}>Начать беседу заново?</DialogTitle>
              <DialogContent>
                <Typography sx={{ fontWeight: 600 }}>
                  {chat.title ?? chat.chatId} · {chat.chatId} · поколение {chat.generation}
                </Typography>
                <DialogContentText id={titleId + '-description'}>
                  Сброс удалит историю, профили, настройки и аналитику этого поколения, включая
                  картинки, веб-поиск и токены. Бот начнёт новое подключение.
                </DialogContentText>
                {notice && <Alert severity="warning">{notice}</Alert>}
                {card.state !== 'shown' && (
                  <Button onClick={() => repeat((v) => v + 1)}>Проверить состояние</Button>
                )}
              </DialogContent>
              <DialogActions>
                <Button
                  autoFocus
                  disabled={busy || card.state !== 'shown'}
                  onClick={() => answer(false)}
                >
                  Отмена
                </Button>
                <Button
                  color="error"
                  variant="contained"
                  disabled={busy || card.state !== 'shown'}
                  onClick={() => answer(true)}
                >
                  Подтвердить сброс
                </Button>
              </DialogActions>
            </Dialog>
          )}
          {done && (
            <Alert role="status" severity="info">
              {card.state === 'confirmed'
                ? 'Создано новое подключение.'
                : 'Сброс отменён. Беседа остаётся на паузе.'}
            </Alert>
          )}
          {done ? (
            <Button
              variant="outlined"
              onClick={() => {
                sessionStorage.removeItem(slot);
                setId('');
                setCard(null);
                refresh();
              }}
            >
              Обновить список
            </Button>
          ) : (
            <Button variant="outlined" onClick={() => repeat((v) => v + 1)}>
              Проверить состояние
            </Button>
          )}
        </>
      )}
      {(notice || command.message) && (
        <Alert role="status" severity="info">
          {notice || command.message}
        </Alert>
      )}
    </Paper>
  );
}

export function ResetReceipt({ client, chat }: { client: CabinetClient; chat: CabinetChat }) {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const slot = 'cabinet-reset-receipt/' + chat.chatId;
    const readSlot = () => {
      try {
        return sessionStorage.getItem(slot);
      } catch {
        return null;
      }
    };
    const saved = readSlot();
    if (!saved) return;
    let active = true;
    const check = async () => {
      try {
        const target = JSON.parse(saved);
        const result = await client.detail<ResetCard>({ ...target, operation: 'reset_status' });
        if (!active) return;
        if (result.state === 'confirmed' || result.state === 'cancelled') {
          setNotice(
            result.state === 'confirmed'
              ? 'Создание нового подключения подтверждено.'
              : 'Сброс отменён.',
          );
          sessionStorage.removeItem(slot);
        }
      } catch {
        if (active) setNotice('Результат предыдущего сброса требует проверки.');
      }
    };
    const poll = () => {
      if (readSlot())
        check().catch(() => {
          if (active) setNotice('Результат предыдущего сброса требует проверки.');
        });
    };
    poll();
    const timer = setInterval(poll, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [client, chat.chatId]);
  return notice ? (
    <Alert role="status" severity="info">
      {notice}
    </Alert>
  ) : null;
}
