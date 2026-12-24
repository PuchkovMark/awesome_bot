import { useState } from 'react';
import { ReadWarning } from '../../shared/ui/ReadWarning';
import { useLiveRead } from '../../shared/live/useLiveRead';
import { useLiveStamp } from '../../shared/live/LiveChanges';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { CabinetChat, CabinetBalance } from '../../../../src/contracts/cabinet-bot';
import type { CabinetClient } from '../../shared/api';
import type { useChatCommand } from './useChatCommand';
import { LiveValue } from '../../shared/ui/LiveValue';
import { CoverageNotice } from '../../shared/ui/CoverageNotice';
const liveCount = (n: string | number) => <LiveValue>{BigInt(n).toLocaleString('ru')}</LiveValue>;
export function ChatBudget({
  client,
  cmd,
  chat,
  reload,
}: {
  client: CabinetClient;
  cmd: ReturnType<typeof useChatCommand>;
  chat: CabinetChat;
  reload: number;
}) {
  const stamp = useLiveStamp('budget');
  const read = useLiveRead(
    'budget/' + chat.chatId + '/' + chat.generation,
    stamp === undefined ? undefined : stamp + '/' + reload,
    (_, signal) =>
      client.detail(
        { operation: 'budget', chatId: chat.chatId, generation: chat.generation },
        signal,
      ),
  );
  const budget = read?.data,
    error = read?.error?.message;
  return (
    <Paper component="section" variant="outlined" className="content-card">
      <Typography component="h2" variant="h6">
        Бюджет за последние 24 часа
      </Typography>
      <ReadWarning read={read} section="остаток" />
      {budget ? (
        <>
          <CoverageNotice
            missingTokens={
              budget.total.incompleteAttempts > 0 ||
              (budget.initiative?.incompleteAttempts ?? 0) > 0
            }
          />
          <BudgetLimit
            title={chat.kind === 'group' ? 'Общение' : 'Личный диалог'}
            field="total"
            balance={budget.total}
            cmd={cmd}
            stale={!!error}
          />
          {budget.initiative && (
            <BudgetLimit
              title="Самостоятельные реплики"
              field="initiative"
              balance={budget.initiative}
              cmd={cmd}
              stale={!!error}
            />
          )}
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
      {cmd.pending && cmd.retry && !cmd.busy && (
        <Button variant="outlined" onClick={() => cmd.send(cmd.pending!)}>
          Повторить изменение предела
        </Button>
      )}
    </Paper>
  );
}

function BudgetLimit({
  title,
  field,
  balance,
  cmd,
  stale,
}: {
  title: string;
  field: 'total' | 'initiative';
  balance: CabinetBalance;
  cmd: ReturnType<typeof useChatCommand>;
  stale: boolean;
}) {
  const [edit, setEdit] = useState<{ raw: string; base: string } | null>(null);
  const current = String(balance.limit);
  const expected = balance.configured;
  const base = String(expected) + '/' + current;
  const raw = edit?.raw ?? current;
  const n = Number(raw);
  const valid = /^\d+$/.test(raw) && Number.isSafeInteger(n);
  const changed = !valid || BigInt(n) !== BigInt(current);
  if (edit && !changed) setEdit(null);
  const conflict = edit !== null && edit.base !== base;
  const blocked = expected === undefined || cmd.busy || !!cmd.pending || stale;
  const standard = balance.defaultLimit;
  return (
    <form
      className="budget-row"
      data-unsaved={changed}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && expected !== undefined && !blocked && !conflict && changed)
          cmd.send({ operation: 'set_budget', field, expected, value: n });
      }}
    >
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
        {title}
      </Typography>
      <p>
        Расход {liveCount(balance.confirmed)} · Резерв {liveCount(balance.reserved)} · Остаток{' '}
        {liveCount(balance.remaining)}
      </p>
      {balance.incompleteAttempts > 0 && (
        <p>
          Попыток без замера токенов · <LiveValue>{balance.incompleteAttempts}</LiveValue>
        </p>
      )}
      <p>
        Сейчас {liveCount(balance.limit)} · Штатный{' '}
        {standard === undefined ? 'неизвестен' : liveCount(standard)}
      </p>
      {expected === undefined && (
        <Alert severity="info">Изменение лимита доступно после обновления Пенька.</Alert>
      )}
      <div className="control-fields">
        <TextField
          label="Предел токенов"
          name="limit"
          size="small"
          required
          value={raw}
          disabled={expected === undefined || cmd.busy || !!cmd.pending}
          error={!valid}
          helperText={
            !valid
              ? 'Введите целое число от 0 до 9 007 199 254 740 991'
              : changed
                ? 'После сохранения · ' + n.toLocaleString('ru')
                : undefined
          }
          onChange={(e) => setEdit({ base: edit?.base ?? base, raw: e.target.value })}
          slotProps={{
            htmlInput: { inputMode: 'numeric', 'aria-label': 'Предел токенов · ' + title },
          }}
        />
        <Button
          variant="contained"
          type="submit"
          disabled={blocked || conflict || !changed || !valid}
        >
          Сохранить предел
        </Button>
        {changed && (
          <Button type="button" disabled={cmd.busy || !!cmd.pending} onClick={() => setEdit(null)}>
            Сбросить ввод
          </Button>
        )}
        <Button
          variant="outlined"
          type="button"
          disabled={blocked || standard === undefined || conflict}
          onClick={() => {
            if (
              standard !== undefined &&
              expected !== undefined &&
              window.confirm(
                `Вернуть штатный предел для «${title}» — ${BigInt(standard).toLocaleString('ru')} токенов?${changed ? ' Ввод будет сброшен.' : ''}`,
              )
            ) {
              setEdit(null);
              cmd.send({ operation: 'set_budget', field, expected, value: null });
            }
          }}
        >
          Вернуть штатное значение
        </Button>
      </div>
      {valid && n === 0 && (
        <p role="status">
          {field === 'total'
            ? 'При нуле Пенёк не сможет расходовать токены этого диалога.'
            : 'При нуле Пенёк не сможет начинать разговор самостоятельно.'}
        </p>
      )}
      {conflict && (
        <Alert
          severity="warning"
          action={<Button onClick={() => setEdit({ raw, base })}>Оставить мой ввод</Button>}
        >
          Предел изменился. Проверьте новое значение перед сохранением.
        </Alert>
      )}
    </form>
  );
}
