import { DraftEditor } from './controls/useEditorDraft';
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import type { CabinetTarget } from '../../../src/contracts/cabinet-bot';
import type { ControlState } from '../../../src/contracts/cabinet-controls';
import type { CabinetReminder } from '../../../src/contracts/cabinet-reminders';
import { CabinetError, type CabinetClient } from '../shared/api';
import type { View } from '../shared/local-route';
import { useLiveRead } from '../shared/live/useLiveRead';
import { ReadWarning } from '../shared/ui/ReadWarning';
import { CabinetErrorPage } from '../shared/ui/CabinetErrorPage';
import { matches, type ControlReceipt } from './controls/control-receipts';
import { GroupReminder } from './controls/GroupReminder';
import type { Command } from './controls/CommandFeedback';
import { canLeaveControls } from './controls/navigation';
import './reminders.css';

const states = {
  draft: 'Нужно уточнить',
  pending: 'Запланировано',
  sending: 'Отправляется',
  cancelled: 'Отменено',
  missed: 'Срок прошёл',
  delivered: 'Доставлено',
  unknown: 'Доставка не подтверждена',
};
function recipient(r: CabinetReminder) {
  const title = r.title ?? r.chatId;
  switch (r.kind) {
    case 'group':
      return 'Всем · ' + title;
    case 'private':
      return 'В личные сообщения';
    case 'reply':
      return 'Ответ вам · ' + title;
  }
}
const identity = (r: CabinetReminder) => [r.kind, r.chatId, r.generation, r.id].join('/');
function when(r: CabinetReminder) {
  if (r.dueAt === null) return { date: 'Без даты', time: '' };
  const timeZone = r.timezone ?? 'UTC';
  const date = new Date(r.dueAt);
  return {
    date: date.toLocaleDateString('ru', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone,
    }),
    time: date.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit', timeZone }),
  };
}
function Remaining({ expires }: { expires: number }) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  return (
    <>{now >= expires ? 'Срок истёк' : 'Осталось ' + Math.ceil((expires - now) / 60000) + ' мин'}</>
  );
}
function forItem(row: ControlReceipt, item: CabinetReminder) {
  return matches(row, item, item.kind + '/' + item.id);
}
function cancellationLabel(row: ControlReceipt) {
  const match = /^(group|private|reply)\/([1-9]\d*)$/u.exec(row.subject);
  const kind = match?.[1];
  const suffix =
    (match ? ' №' + match[2] : '') +
    (kind === 'group' || kind === 'reply'
      ? ' · беседа №' + (Number(row.chatId.slice(3)) - 2_000_000_000)
      : '') +
    (row.cancellation ? ' · попытка «' + row.cancellation + '»' : '');
  if (kind === 'private')
    return { title: 'Личное напоминание' + suffix, object: 'личного напоминания' + suffix };
  if (kind === 'reply') return { title: 'Ответ вам' + suffix, object: 'ответа вам' + suffix };
  const who = kind === 'group' ? ' всем' : '';
  return { title: 'Напоминание' + who + suffix, object: 'напоминания' + who + suffix };
}
function Cancellation({ row, command }: { row: ControlReceipt; command: Command }) {
  const label = cancellationLabel(row);
  const notice = command.notice?.requestId === row.requestId ? command.notice : undefined;
  return (
    <div role="status" className="cancellation">
      <strong>{label.title}</strong>
      <small>
        {command.sending === row.requestId ? 'Проверяем отмену…' : 'Отмена не подтверждена.'}
      </small>
      {notice && <small>{notice.text}</small>}
      <Button
        aria-label={'Сверить отмену ' + label.object}
        disabled={command.busy}
        onClick={() => command.check(row)}
      >
        Сверить отмену
      </Button>
    </div>
  );
}
interface Props {
  client: CabinetClient;
  command: Command;
  view: View;
  denied: (error: CabinetError) => void;
  stamp: string;
  group?: { chat: CabinetTarget; data: ControlState };
}
export function ReminderList({ view, group, client, command, denied, stamp }: Props) {
  const [retry, bump] = useState(0);
  const [filter, select] = useState('next');
  const editor = useContext(DraftEditor);
  const restored = editor?.draft?.kind === 'reminder' ? editor.draft : undefined;
  const [editing, edit] = useState<number | undefined>(
    restored ? (restored.draft?.id ?? 0) : undefined,
  );
  const [removed, remove] = useState<string>();
  const chat = group?.chat;
  const key = view + '/' + (chat ? chat.chatId + '/' + chat.generation : 'mine');
  const read = useLiveRead(
    'schedule/' + key,
    stamp + '/' + retry,
    (_, signal) =>
      client.detail(
        chat
          ? { operation: 'group_reminders', chatId: chat.chatId, generation: chat.generation, view }
          : { operation: 'my_reminders', view },
        signal,
      ),
    undefined,
    false,
  );
  const close = useEffectEvent(denied);
  const error = read?.error;
  useLayoutEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'sign_in_required', 'stale_request'].includes(error.reason)
    )
      close(error);
  }, [error]);
  const saved = command.notice?.target;
  const highlight = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (saved?.kind === 'reminder' && highlight.current)
      highlight.current.scrollIntoView?.({ block: 'nearest' });
  }, [saved, !!read?.data?.items.some((r) => r.kind === 'group' && String(r.id) === saved?.id)]);
  const pending = command.receipts.filter((row) => row.kind === 'cancelReminder');
  const remaining = (items: CabinetReminder[]) =>
    pending
      .filter(
        (row) =>
          !items.some((item) => forItem(row, item)) &&
          (!row.otherList || read?.data?.items.some((item) => forItem(row, item))),
      )
      .map((row) => <Cancellation key={row.requestId} row={row} command={command} />);
  if (!read?.data)
    return (
      <>
        {remaining([])}
        {error ? (
          <CabinetErrorPage section="расписание" retry={() => bump((n) => n + 1)} />
        ) : (
          <Alert severity="info">Загружаем расписание…</Alert>
        )}
      </>
    );
  const items = read.data.items;
  const drafts = items.filter((item) => item.state === 'draft');
  const visible = items.filter(
    (item) =>
      item.state !== 'draft' &&
      (filter === 'all' || (filter === 'next') === ['pending', 'sending'].includes(item.state)),
  );
  const draft = group?.data.drafts.find((d) => d.id === editing);
  function cancel(item: CabinetReminder) {
    const { date, time } = when(item);
    command.save(item.version, item)(
      { kind: 'cancelReminder', source: item.kind, id: item.id },
      [
        'Отменить отправку?',
        recipient(item),
        'Автор · ' + (item.mine ? 'Вы' : (item.name ?? item.author)),
        date + ' · ' + time + ' ' + (item.timezone ?? 'UTC'),
        item.text,
        'Пенёк не отправит это напоминание. Восстановить его нельзя.',
      ].join('\n'),
      undefined,
      () => remove(identity(item)),
    );
  }
  return (
    <Stack spacing={2.5}>
      {remaining(visible)}
      <ReadWarning read={read} section="расписание" />
      <Stack
        direction="row"
        useFlexGap
        sx={{ gap: 1, flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <TextField
          select
          size="small"
          label="Показать"
          value={filter}
          onChange={(e) => select(e.target.value)}
          sx={{ minWidth: 196 }}
        >
          <MenuItem value="next">Запланированные</MenuItem>
          <MenuItem value="past">Завершённые</MenuItem>
          <MenuItem value="all">Все</MenuItem>
        </TextField>
        {group && editing === undefined && (
          <Button variant="contained" disabled={!!error} onClick={() => edit(0)}>
            Назначить всем
          </Button>
        )}
      </Stack>
      {group && editing !== undefined && (
        <GroupReminder
          key={editing}
          data={group.data}
          initial={draft}
          pending={command.receipts.some(
            (row) => row.kind === 'reminder' && row.subject === 'draft/' + editing,
          )}
          close={() => {
            editor?.change(undefined);
            edit(undefined);
            select('next');
          }}
          save={command.save(group.data.token)}
        />
      )}
      {visible.length === 0 ? (
        <Typography color="text.secondary">
          {filter === 'past'
            ? 'Завершённых отправок пока нет.'
            : filter === 'all'
              ? 'Напоминаний пока нет.'
              : 'Нет запланированных отправок.'}
        </Typography>
      ) : (
        <ul className="schedule">
          {visible.map((item, i) => {
            const { date, time } = when(item);
            const checks = pending.filter((row) => forItem(row, item));
            const state = removed === identity(item) ? 'cancelled' : item.state;
            const highlightItem =
              saved?.kind === 'reminder' && item.kind === 'group' && String(item.id) === saved.id;
            return (
              <li
                key={identity(item)}
                ref={highlightItem ? highlight : undefined}
                className={highlightItem ? 'recent' : undefined}
              >
                {(!i || when(visible[i - 1]!).date !== date) && <h2>{date}</h2>}
                <div className="scheduled-item">
                  <div>
                    <strong>{time}</strong>
                    <small>{item.timezone}</small>
                  </div>
                  <div>
                    {state !== 'cancelled' && item.text && <strong>{item.text}</strong>}
                    <small>
                      {group ? '' : recipient(item) + ' · '}
                      {item.kind === 'group'
                        ? 'Автор · ' + (item.mine ? 'Вы' : (item.name ?? item.author)) + ' · '
                        : ''}
                      {states[state]}
                    </small>
                  </div>
                  {checks.length > 0 ? (
                    <div>
                      {checks.map((row) => (
                        <Cancellation key={row.requestId} row={row} command={command} />
                      ))}
                    </div>
                  ) : (
                    state === 'pending' && (
                      <Button color="secondary" disabled={!!error} onClick={() => cancel(item)}>
                        Отменить отправку
                      </Button>
                    )
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {drafts.length > 0 && (
        <section className="schedule">
          <h2>Нужно уточнить</h2>
          {drafts.map((item) => (
            <div className="scheduled-item" key={identity(item)}>
              <small>{item.expiresAt !== null && <Remaining expires={item.expiresAt} />}</small>
              <div>
                <strong>{item.text}</strong>
                <small>{recipient(item)}</small>
              </div>
              {group ? (
                <Button
                  disabled={!!error || !group.data.drafts.some((d) => d.id === item.id)}
                  onClick={() => {
                    if (canLeaveControls()) edit(item.id);
                  }}
                >
                  Уточнить
                </Button>
              ) : (
                <small>Продолжите в VK</small>
              )}
            </div>
          ))}
        </section>
      )}
    </Stack>
  );
}
