import { useLiveRead } from '../../shared/live/useLiveRead';
import { useLiveStamp } from '../../shared/live/LiveChanges';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useCallback, useState } from 'react';
import type {
  CabinetChat,
  CabinetBudget,
  CabinetBalance,
} from '../../../../src/contracts/cabinet-bot';
import type { CabinetClient } from '../../shared/api';
import { useChatCommand } from './useChatCommand';
import { LiveValue } from '../../shared/ui/LiveValue';
import { CoverageNotice } from '../../shared/ui/CoverageNotice';
const liveCount = (n: string | number) => <LiveValue>{BigInt(n).toLocaleString('ru')}</LiveValue>;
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
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const cmd = useChatCommand(client, chat, refresh, 'budget');
  const stamp = useLiveStamp('budget');
  const read = useLiveRead(
    'budget/' + chat.chatId + '/' + chat.generation,
    stamp === undefined ? undefined : stamp + '/' + reload + '/' + version,
    (_, signal) =>
      client.detail<CabinetBudget>(
        { operation: 'budget', chatId: chat.chatId, generation: chat.generation },
        signal,
      ),
  );
  const budget = read?.data,
    error = read?.error?.message;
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
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
        {title}
      </Typography>
      <p>
        Расход {liveCount(v.confirmed)} · Резерв {liveCount(v.reserved)} · Остаток{' '}
        {liveCount(v.remaining)}
      </p>
      {v.incompleteAttempts > 0 && (
        <p>
          Попыток без замера токенов · <LiveValue>{v.incompleteAttempts}</LiveValue>
        </p>
      )}
      <div className="control-fields">
        <TextField
          label="Предел токенов"
          name="limit"
          type="number"
          size="small"
          required
          defaultValue={String(v.limit)}
          slotProps={{ htmlInput: { min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 } }}
        />
        <Button variant="contained" type="submit" disabled={cmd.busy || !!cmd.pending}>
          Сохранить предел
        </Button>
        <Button
          variant="outlined"
          disabled={cmd.busy || !!cmd.pending}
          type="button"
          onClick={() => void cmd.send({ operation: 'set_budget', field, value: null })}
        >
          Вернуть штатное значение
        </Button>
      </div>
    </form>
  );
  return (
    <Paper component="section" variant="outlined" className="content-card">
      <Typography component="h2" variant="h6">
        Бюджет за последние 24 часа
      </Typography>
      {budget ? (
        <>
          <CoverageNotice
            missingTokens={
              budget.total.incompleteAttempts > 0 ||
              (budget.initiative?.incompleteAttempts ?? 0) > 0
            }
          />
          {row(chat.kind === 'group' ? 'Общение' : 'Личный диалог', 'total', budget.total)}
          {budget.initiative && row('Самостоятельные реплики', 'initiative', budget.initiative)}
          <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
            Новые рисунки
          </Typography>
          <p>
            Свободно <LiveValue>{budget.images.remaining}</LiveValue> из{' '}
            <LiveValue>{budget.images.limit}</LiveValue> мест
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
      {cmd.message && (
        <Alert severity="info" role="status">
          {cmd.message}
        </Alert>
      )}
      {cmd.pending && !cmd.busy && (
        <Button variant="outlined" onClick={() => void cmd.send(cmd.pending!)}>
          Повторить изменение предела
        </Button>
      )}
    </Paper>
  );
}
