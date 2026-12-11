import { useCallback, useEffect, useState } from 'react';
import type { CabinetChat, CabinetBudget, CabinetBalance } from '../../src/contracts/cabinet-bot';
import type { CabinetClient } from './api';
import { useChatCommand } from './ChatSettings';
const number = (n: string | number) => BigInt(n).toLocaleString('ru');
export function ChatBudget({
  client,
  chat,
  reload,
}: {
  client: CabinetClient;
  chat: CabinetChat;
  reload: number;
}) {
  const [version, setVersion] = useState(0);
  const [budget, setBudget] = useState<CabinetBudget | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const cmd = useChatCommand(client, chat, refresh, 'budget');
  useEffect(() => {
    let active = true;
    void client
      .detail<CabinetBudget>({
        operation: 'budget',
        chatId: chat.chatId,
        generation: chat.generation,
      })
      .then((data) => {
        if (active) {
          setBudget(data);
          setError('');
        }
      })
      .catch((e: Error) => {
        if (active) {
          setBudget(null);
          setError(e.message);
        }
      });
    return () => {
      active = false;
    };
  }, [client, chat.chatId, chat.generation, reload, version]);
  const row = (title: string, field: 'total' | 'initiative', v: CabinetBalance) => (
    <form
      key={field + v.limit}
      className="budget-row"
      onSubmit={(e) => {
        e.preventDefault();
        const n = Number(new FormData(e.currentTarget).get('limit'));
        if (Number.isSafeInteger(n) && n >= 0)
          void cmd.send({ operation: 'set_budget', field, value: n });
      }}
    >
      <h4>{title}</h4>
      <p>
        Расход {number(v.confirmed)} · Резерв {number(v.reserved)} · Остаток {number(v.remaining)}
      </p>
      {v.incompleteAttempts > 0 && <p>Попыток с неполными данными — {v.incompleteAttempts}</p>}
      <div className="control-fields">
        <label>
          Предел токенов{' '}
          <input
            type="number"
            name="limit"
            min="0"
            max={Number.MAX_SAFE_INTEGER}
            step="1"
            required
            defaultValue={String(v.limit)}
          />
        </label>
        <button className="subtle" disabled={cmd.busy || !!cmd.pending}>
          Сохранить предел
        </button>
        <button
          className="subtle"
          disabled={cmd.busy || !!cmd.pending}
          type="button"
          onClick={() => void cmd.send({ operation: 'set_budget', field, value: null })}
        >
          Вернуть штатное значение
        </button>
      </div>
    </form>
  );
  return (
    <section>
      <h3>Бюджет за последние 24 часа</h3>
      {budget ? (
        <>
          {row(chat.kind === 'group' ? 'Общение' : 'Личный диалог', 'total', budget.total)}
          {budget.initiative && row('Самостоятельные реплики', 'initiative', budget.initiative)}
          <h4>Новые рисунки</h4>
          <p>
            Свободно {budget.images.remaining} из {budget.images.limit} мест
            {chat.kind === 'group' ? ' · До ' + budget.images.authorLimit + ' на автора' : ''}
          </p>
          {budget.images.decline && (
            <p>
              Последний отказ по квоте ·{' '}
              {budget.images.decline.reason === 'author'
                ? 'Достигнут предел автора'
                : budget.images.decline.reason === 'chat'
                  ? 'Достигнут предел беседы'
                  : 'Достигнуты пределы беседы и автора'}
            </p>
          )}
        </>
      ) : (
        <p>{error || 'Загружаем остатки…'}</p>
      )}
      {cmd.message && <p role="status">{cmd.message}</p>}
      {cmd.pending && !cmd.busy && (
        <button className="subtle" onClick={() => void cmd.send(cmd.pending!)}>
          Повторить изменение предела
        </button>
      )}
    </section>
  );
}
