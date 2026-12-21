import { useEffect, useRef, useState } from 'react';
import type { CabinetChat, ResetCard } from '../../../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from '../../shared/api';
import {
  clearReceipt,
  readReset,
  saveDecision,
  type ResetTicket,
  type ResetEntry,
} from './resetStorage';

type Receipt = ResetEntry | { kind: 'sending' } | { kind: 'finished'; message: string };
function outcome(card: ResetCard) {
  if (card.state === 'confirmed') return 'Создание нового подключения подтверждено.';
  if (card.state === 'cancelled') return 'Сброс отменён.';
}
const pending = 'Результат предыдущего сброса требует проверки.';
export function useResetReceipt(client: CabinetClient, chat: CabinetChat) {
  const [entry, setEntry] = useState<Receipt>(() => readReset(chat));
  const target = chat.generation + '/' + chat.revision + '/' + chat.state;
  const [previous, setPrevious] = useState(target);
  if (target !== previous) {
    setPrevious(target);
    if (entry.kind !== 'checking' && entry.kind !== 'sending' && entry.kind !== 'finished')
      setEntry(readReset(chat));
  }
  const writing = useRef<AbortController | null>(null);
  const reload = () => setEntry(readReset(chat));
  function finish(ticket: ResetTicket, message: string) {
    setEntry({ kind: 'finished', message });
    clearReceipt(ticket);
  }
  useEffect(
    () => () => {
      writing.current?.abort();
      writing.current = null;
    },
    [client, chat.chatId],
  );
  useEffect(() => {
    if (entry.kind !== 'checking') return;
    const { ticket } = entry;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      try {
        const result = await client.detail({ ...ticket, operation: 'reset_status' }, signal);
        if (signal.aborted) return;
        const message = outcome(result);
        if (message) {
          finish(ticket, message);
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        if (
          error instanceof CabinetError &&
          ['sign_in_required', 'forbidden', 'invalid_request', 'stale_request'].includes(
            error.reason,
          )
        ) {
          finish(ticket, error.message);
          return;
        }
      }
      if (!signal.aborted) timer = setTimeout(poll, 5000);
    }
    function poll() {
      check().catch(() => {
        if (!signal.aborted) setEntry({ kind: 'finished', message: pending });
      });
    }
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, entry]);
  function decide(ticket: ResetTicket, confirm: boolean) {
    if (writing.current || entry.kind !== 'ready' || !saveDecision(chat, ticket)) return false;
    const controller = new AbortController();
    writing.current = controller;
    setEntry({ kind: 'sending' });
    const resume = () => {
      if (controller.signal.aborted) return;
      writing.current = null;
      setEntry({ kind: 'checking', ticket });
    };
    client
      .detail(
        { ...ticket, operation: confirm ? 'confirm_reset' : 'cancel_reset' },
        controller.signal,
      )
      .then((card) => {
        if (controller.signal.aborted) return;
        const message = outcome(card);
        if (!message) {
          resume();
          return;
        }
        writing.current = null;
        finish(ticket, message);
      })
      .catch(resume);
    return true;
  }
  const notice =
    entry.kind === 'finished'
      ? entry.message
      : entry.kind === 'blocked'
        ? 'Хранилище вкладки недоступно. Не удалось проверить предыдущую операцию.'
        : entry.kind === 'invalid'
          ? 'Не удалось прочитать сохранённые данные сброса.'
          : entry.kind === 'sending'
            ? 'Отправляем решение…'
            : entry.kind === 'checking'
              ? pending
              : '';
  return { entry, notice, reload, decide };
}
