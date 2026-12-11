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
  const dialog = useRef<HTMLDialogElement>(null);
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
    <section>
      <h3>Работа бота</h3>
      {data ? (
        <div className="control-fields">
          {data.mode !== null && (
            <label>
              Режим беседы{' '}
              <select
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
              </select>
            </label>
          )}
          <button
            type="button"
            className="subtle"
            aria-haspopup={data.enabled ? 'dialog' : undefined}
            disabled={cmd.busy || !!cmd.pending}
            onClick={() => {
              if (data.enabled) dialog.current?.showModal();
              else void cmd.send({ operation: 'set_chat_enabled', enabled: true });
            }}
          >
            {data.enabled ? 'Выключить бота' : 'Включить бота'}
          </button>
          {data.enabled && (
            <dialog
              ref={dialog}
              className="disable-dialog"
              aria-labelledby={titleId}
              aria-describedby={titleId + '-description'}
            >
              <h2 id={titleId}>Выключить бота?</h2>
              <p id={titleId + '-description'}>
                В диалоге «{chat.title ?? chat.chatId}» бот перестанет отвечать и записывать новые
                сообщения в журнал. Его можно включить снова.
              </p>
              <div className="dialog-actions">
                <button type="button" className="subtle" onClick={() => dialog.current?.close()}>
                  Отмена
                </button>
                <button
                  type="button"
                  className="subtle disable-action"
                  disabled={cmd.busy || !!cmd.pending}
                  onClick={() => {
                    if (!dialog.current?.open) return;
                    dialog.current.close();
                    void cmd.send({ operation: 'set_chat_enabled', enabled: false });
                  }}
                >
                  Выключить
                </button>
              </div>
            </dialog>
          )}
        </div>
      ) : (
        <p>{error || 'Загружаем настройки…'}</p>
      )}
      {cmd.message && <p role="status">{cmd.message}</p>}
      {cmd.pending && !cmd.busy && (
        <button className="subtle" onClick={() => void cmd.send(cmd.pending!)}>
          Повторить команду
        </button>
      )}
    </section>
  );
}
