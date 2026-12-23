import { useState } from 'react';
import { Alert, Button, Stack, TextField, Typography } from '@mui/material';
import { reminderLength, reminderTextLimit } from '../../../../src/contracts/reminder-text';
import type { ControlState } from '../../../../src/contracts/cabinet-controls';
import type { Save } from './useControlCommand';

type Data = Pick<ControlState, 'token' | 'drafts' | 'timezone' | 'mode'>;
function localMinute(timeZone: string) {
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(Date.now());
  return date.replace(' ', 'T');
}
export function GroupReminder({
  data,
  save,
  initial,
  close,
}: {
  data: Data;
  save: Save;
  initial?: Data['drafts'][number] | undefined;
  close?: () => void;
}) {
  const [form, set] = useState<
    | {
        text: string;
        at: string;
        draft: { id: number; token: string } | null;
        expected: string;
        zone: string;
      }
    | undefined
  >(
    initial
      ? {
          text: initial.text,
          at: '',
          draft: { id: initial.id, token: initial.token },
          expected: data.token,
          zone: data.timezone,
        }
      : undefined,
  );
  const draft = form ?? {
    text: '',
    at: '',
    draft: null,
    expected: data.token,
    zone: data.timezone,
  };
  const { at, text } = draft;
  const length = reminderLength(text);
  const past = !!at && at <= localMinute(data.timezone);
  const stale = draft.expected !== data.token || draft.zone !== data.timezone;
  const preview =
    '@all Напоминание.\n' +
    text
      .trim()
      .replaceAll('@', '＠')
      .replaceAll('*', '＊')
      .replaceAll('[', '［')
      .replaceAll(']', '］');
  return (
    <Stack spacing={2} data-unsaved={!!form}>
      <Typography variant="h6" component="h2">
        {draft.draft ? 'Уточнить напоминание' : 'Напоминание всем'}
      </Typography>

      {data.mode === 'silent' && (
        <Alert severity="info">
          В молчаливом режиме рассылка отключена. Смените режим в разделе «Поведение Пенька».
        </Alert>
      )}
      <TextField
        autoFocus
        multiline
        minRows={2}
        label="Что напомнить"
        value={text}
        onChange={(e) => set({ ...draft, text: e.target.value })}
        error={length > reminderTextLimit}
        helperText={
          length +
          ' / ' +
          reminderTextLimit +
          (length > reminderTextLimit ? ' · Сократите текст' : '')
        }
      />
      <TextField
        type="datetime-local"
        slotProps={{ inputLabel: { shrink: true } }}
        label={'Когда · ' + data.timezone}
        value={at}
        onChange={(e) => set({ ...draft, at: e.target.value })}
        error={past}
        helperText={
          past ? 'Выберите будущее время в беседе.' : 'Время указано по часовому поясу беседы.'
        }
      />
      {stale && (
        <Alert severity="warning">
          {draft.zone !== data.timezone
            ? 'Часовой пояс изменился с ' +
              draft.zone +
              ' на ' +
              data.timezone +
              '. Проверьте время.'
            : 'Настройки беседы изменились. Проверьте параметры отправки.'}
          <Button onClick={() => set({ ...draft, expected: data.token, zone: data.timezone })}>
            Параметры проверены
          </Button>
        </Alert>
      )}
      {length > 0 && (
        <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview}</Typography>
      )}
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        <Button
          variant="contained"
          disabled={
            stale || !length || length > reminderTextLimit || past || !at || data.mode === 'silent'
          }
          onClick={() =>
            save(
              { kind: 'reminder', at, text: text.trim(), draft: draft.draft },
              'Отправить всем ' + at.replace('T', ' ') + ' (' + data.timezone + ')?\n' + preview,
              draft.expected,
              () => {
                set((current) => (current === form ? undefined : current));
                close?.();
              },
            )
          }
        >
          Назначить напоминание
        </Button>
        {(form || close) && (
          <Button
            onClick={() => {
              set(undefined);
              close?.();
            }}
          >
            {form ? 'Сбросить ввод' : 'Закрыть'}
          </Button>
        )}
      </Stack>
    </Stack>
  );
}
