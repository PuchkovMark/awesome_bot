import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  cabinetQuery,
  type CabinetChat,
  type CabinetChange,
} from '../../../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from '../../shared/api';

type ChangeInput<T> = T extends CabinetChange
  ? Omit<T, 'requestId' | 'chatId' | 'generation'>
  : never;

function restore(slot: string, chat: CabinetChat): CabinetChange | null {
  try {
    const saved = sessionStorage.getItem(slot);
    if (!saved) return null;
    const query = cabinetQuery(JSON.parse(saved));
    if (
      query &&
      (query.operation === 'set_budget' ||
        query.operation === 'continue_chat' ||
        query.operation === 'set_chat_enabled' ||
        query.operation === 'set_chat_mode') &&
      query.chatId === chat.chatId &&
      query.generation === chat.generation
    )
      return query;
  } catch {
    // При недоступном хранилище запись будет отклонена до отправки.
  }
  return null;
}
const waiting = 'Команда выполняется. Проверяем результат…';

export function useChatCommand(
  client: CabinetClient,
  chat: CabinetChat,
  refresh: () => void,
  section: string,
) {
  const slot = 'cabinet-command/' + section + '/' + chat.chatId + '/' + chat.generation;
  const [pending, setPending] = useState<CabinetChange | null>(() => restore(slot, chat));
  const [message, setMessage] = useState(pending ? waiting : '');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const writing = useRef(false);
  const version = useRef(0);
  const refreshAfterRead = useEffectEvent(refresh);
  useEffect(
    () => () => {
      version.current++;
      writing.current = false;
    },
    [client, slot],
  );
  const forget = useCallback(
    (text: string) => {
      setPending(null);
      setRetry(false);
      setMessage(text);
      try {
        sessionStorage.removeItem(slot);
      } catch {
        // При следующем входе всё равно разрешено только чтение статуса.
      }
    },
    [slot],
  );
  useEffect(() => {
    if (
      !pending ||
      busy ||
      pending.chatId !== chat.chatId ||
      pending.generation !== chat.generation
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const result = await client.detail(
          {
            operation: 'command_status',
            requestId: pending.requestId,
            chatId: pending.chatId,
            generation: pending.generation,
          },
          signal,
        );
        if (signal.aborted || writing.current) return;
        if (result.state === 'done') {
          forget('Изменение сохранено.');
          refreshAfterRead();
          return;
        }
        setRetry(result.state === 'absent');
        setMessage(
          result.state === 'working'
            ? waiting
            : 'Результат требует проверки. Можно повторить ту же команду.',
        );
      } catch (error) {
        if (signal.aborted || writing.current) return;
        if (
          error instanceof CabinetError &&
          ['stale_request', 'forbidden', 'invalid_request'].includes(error.reason)
        ) {
          forget(error.message);
          refreshAfterRead();
          return;
        }
        setMessage('Результат требует проверки. Ждём связи с ботом.');
      }
      timer = setTimeout(poll, 4500);
    };
    function poll() {
      check().catch(() => {
        if (!signal.aborted) setMessage('Результат требует проверки.');
      });
    }
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [pending, busy, client, chat.chatId, chat.generation, forget]);
  function send(change: ChangeInput<CabinetChange>) {
    submit(change).catch(() => setMessage('Результат требует проверки.'));
  }
  async function submit(change: ChangeInput<CabinetChange>) {
    if (writing.current || (pending && !retry)) return;
    const current = ++version.current;
    writing.current = true;
    try {
      const query = pending ?? {
        ...change,
        requestId: crypto.randomUUID(),
        chatId: chat.chatId,
        generation: chat.generation,
      };
      sessionStorage.setItem(slot, JSON.stringify(query));
      setBusy(true);
      setRetry(false);
      setMessage('Отправляем команду…');
      setPending(query);
      try {
        const result = await client.detail(query);
        if (version.current !== current) return;
        if (result.state === 'done') {
          forget('Изменение сохранено.');
          refresh();
        } else setMessage(waiting);
      } catch (error) {
        if (version.current !== current) return;
        if (
          error instanceof CabinetError &&
          ['not_sent', 'stale_request', 'forbidden', 'invalid_request'].includes(error.reason)
        )
          forget(error.message);
        else setMessage('Результат требует проверки.');
      }
    } catch {
      if (version.current === current)
        setMessage('Не удалось сохранить состояние команды. Проверьте настройки браузера.');
    } finally {
      if (version.current === current) {
        writing.current = false;
        setBusy(false);
      }
    }
  }
  return { send, pending, busy, message, retry };
}
