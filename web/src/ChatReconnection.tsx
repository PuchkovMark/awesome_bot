import { useCallback, useEffect, useState } from 'react';
import type { CabinetChat, ResetCard, ResetQuery } from '../../src/contracts/cabinet-bot';
import { pauseReasons } from '../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from './api';
import { useChatCommand } from './ChatSettings';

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
  async function answer(confirm: boolean) {
    if (!card || busy) return;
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
      setBusy(false);
    }
  }
  const done = card?.state === 'confirmed' || card?.state === 'cancelled';
  return (
    <section>
      <h3>Подключение на паузе</h3>
      {chat.reason && <p>{pauseReasons[chat.reason]}</p>}
      {!requestId ? (
        <div className="control-fields">
          <button
            className="subtle"
            disabled={command.busy}
            onClick={() =>
              void command.send({ operation: 'continue_chat', revision: target.revision })
            }
          >
            Продолжить
          </button>
          <button
            className="subtle"
            disabled={!!command.pending || command.busy}
            onClick={() => {
              const id = crypto.randomUUID();
              sessionStorage.setItem(slot, id);
              setId(id);
            }}
          >
            Начать заново
          </button>
        </div>
      ) : (
        <>
          {card && !done && (
            <div role="group" aria-label="Подтверждение сброса">
              <strong>
                {chat.title ?? chat.chatId} · {chat.chatId} · поколение {chat.generation}
              </strong>
              <p>
                Сброс удалит историю, профили, настройки и аналитику этого поколения, включая
                картинки, веб-поиск и токены. Бот начнёт новое подключение.
              </p>
              <div className="control-fields">
                <button
                  className="subtle"
                  disabled={busy || card.state !== 'shown'}
                  onClick={() => void answer(true)}
                >
                  Подтвердить сброс
                </button>
                <button
                  className="subtle"
                  disabled={busy || card.state !== 'shown'}
                  onClick={() => void answer(false)}
                >
                  Отмена
                </button>
              </div>
            </div>
          )}
          {done && (
            <p role="status">
              {card.state === 'confirmed'
                ? 'Создано новое подключение.'
                : 'Сброс отменён. Беседа остаётся на паузе.'}
            </p>
          )}
          {done ? (
            <button
              className="subtle"
              onClick={() => {
                sessionStorage.removeItem(slot);
                setId('');
                setCard(null);
                refresh();
              }}
            >
              Обновить список
            </button>
          ) : (
            <button className="subtle" onClick={() => repeat((v) => v + 1)}>
              Проверить состояние
            </button>
          )}
        </>
      )}
      {(notice || command.message) && <p role="status">{notice || command.message}</p>}
    </section>
  );
}

export function ResetReceipt({ client, chat }: { client: CabinetClient; chat: CabinetChat }) {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const slot = 'cabinet-reset-receipt/' + chat.chatId;
    const saved = sessionStorage.getItem(slot);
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
    void check();
    const timer = setInterval(() => {
      if (sessionStorage.getItem(slot)) void check();
    }, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [client, chat.chatId]);
  return notice ? <p role="status">{notice}</p> : null;
}
