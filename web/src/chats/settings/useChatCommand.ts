import { useCallback, useEffect, useState } from 'react';
import type {
  CabinetChat,
  CabinetChange,
  CommandProgress,
} from '../../../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from '../../shared/api';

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
    const poll = () => {
      check().catch(() => {
        if (active) setMessage('Результат требует проверки.');
      });
    };
    poll();
    const timer = setInterval(poll, 4500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [pending, busy, client, chat.chatId, chat.generation, forget, refresh]);
  function send(change: ChangeInput<CabinetChange>) {
    submit(change).catch(() => {
      setBusy(false);
      setMessage('Не удалось сохранить состояние команды. Проверьте настройки браузера.');
    });
  }
  async function submit(change: ChangeInput<CabinetChange>) {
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
