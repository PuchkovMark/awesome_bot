import { useDraftCompletion } from './useDraftCompletion';
import {
  Autocomplete,
  Alert,
  Button,
  Divider,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import type { EditorProps } from './useControlCommand';
export const modes = { normal: 'Нормальный', active: 'Активный', silent: 'Молчаливый' };
function time(minutes: number) {
  return (
    String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
  );
}
function minutes(value: string) {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(-2));
}
export function Behavior({ data, save }: EditorProps) {
  const persona = data.personas.find((p) => p.id === data.persona);
  const [extension, setExtension] = useState('15');
  const [draft, set] = useState<{ start: string; end: string; token: string }>();
  const saved = useDraftCompletion(draft, () => set(undefined));
  const hours = draft ?? {
    start: time(data.quietHours?.start ?? 1380),
    end: time(data.quietHours?.end ?? 480),
    token: data.token,
  };
  const stale = !!draft && draft.token !== data.token;
  const invalid = !hours.start || !hours.end || hours.start === hours.end;
  const paused = data.pausedUntil && data.pausedUntil > Date.now();
  const display = new Intl.DateTimeFormat('ru', {
    timeZone: data.timezone,
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  return (
    <Stack spacing={2} data-unsaved={!!draft || (!!paused && extension !== '15')}>
      <Typography component="h2" variant="h6">
        {persona ? 'В беседе отвечает ' + persona.name : 'Персонаж беседы'}
      </Typography>
      <Typography color="text.secondary">
        Режим, персонаж и часовой пояс меняются сразу после выбора.
      </Typography>
      <TextField
        select
        label="Режим"
        value={data.mode}
        onChange={(e) => save({ kind: 'mode', mode: e.target.value as keyof typeof modes })}
        helperText="В молчаливом режиме служебные действия продолжают работать."
      >
        {Object.entries(modes).map(([key, label]) => (
          <MenuItem key={key} value={key}>
            {label}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        select
        label="Персонаж"
        disabled={!data.personas.length}
        helperText={
          data.personas.length ? 'Один выбор для всей беседы.' : 'Каталог временно недоступен.'
        }
        value={persona?.id ?? ''}
        onChange={(e) => save({ kind: 'persona', value: e.target.value })}
      >
        {data.personas.map((p) => (
          <MenuItem key={p.id} value={p.id}>
            {p.name}
          </MenuItem>
        ))}
      </TextField>
      <Autocomplete
        disableClearable
        options={[...new Set([data.timezone, 'UTC', ...Intl.supportedValuesOf('timeZone')])]}
        value={data.timezone}
        noOptionsText="Часовой пояс не найден"
        openText="Выбрать"
        closeText="Закрыть"
        onChange={(_, value) => {
          if (value !== data.timezone) save({ kind: 'timezone', value });
        }}
        renderInput={(params) => (
          <TextField
            {...params}
            label="Часовой пояс"
            helperText={'Сейчас в беседе ' + display.format(Date.now())}
          />
        )}
      />
      <Divider />
      <Typography variant="subtitle1">
        Тихие часы ·{' '}
        {data.quietHours
          ? time(data.quietHours.start) + '–' + time(data.quietHours.end)
          : 'выключены'}
      </Typography>
      <Stack direction="row" spacing={1}>
        {(['start', 'end'] as const).map((k) => (
          <TextField
            fullWidth
            type="time"
            key={k}
            label={k === 'start' ? 'Начало' : 'Конец'}
            value={hours[k]}
            onChange={(e) => set({ ...hours, [k]: e.target.value })}
          />
        ))}
      </Stack>
      {invalid ? (
        <Alert severity="info">Укажите разное время начала и окончания.</Alert>
      ) : (
        <Typography variant="body2" color="text.secondary">
          {hours.start}–{hours.end} · {data.timezone}
          {hours.end < hours.start ? ' · окончание на следующий день' : ''}
        </Typography>
      )}
      {stale && (
        <Alert severity="warning">
          Настройки изменились. Сверьте интервал и часовой пояс.
          <Button onClick={() => set({ ...hours, token: data.token })}>
            Оставить свой интервал
          </Button>
        </Alert>
      )}
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Button
          variant="outlined"
          disabled={invalid || stale}
          onClick={() =>
            save(
              {
                kind: 'quietHours',
                hours: { start: minutes(hours.start), end: minutes(hours.end) },
              },
              undefined,
              hours.token,
              saved,
            )
          }
        >
          Сохранить интервал
        </Button>
        {draft && <Button onClick={() => set(undefined)}>Отмена</Button>}
        {data.quietHours && (
          <Button
            onClick={() => save({ kind: 'quietHours', hours: null }, undefined, undefined, saved)}
          >
            Выключить тихие часы
          </Button>
        )}
      </Stack>
      <Divider />
      <Typography>Самостоятельные реплики</Typography>
      {data.autonomousDisabled ? (
        <Alert severity="info">Отключены постоянно</Alert>
      ) : (
        <>
          {paused ? (
            <>
              <Typography>Пауза до {display.format(data.pausedUntil!)}</Typography>
              <TextField
                label="Дополнительные минуты"
                type="number"
                value={extension}
                onChange={(e) => setExtension(e.target.value)}
              />
              <Button
                disabled={!Number.isSafeInteger(+extension) || +extension < 1}
                onClick={() =>
                  save({ kind: 'extend', minutes: +extension }, undefined, undefined, () =>
                    setExtension('15'),
                  )
                }
              >
                Продлить паузу
              </Button>
            </>
          ) : (
            <>
              {data.mode !== 'active' && (
                <Typography variant="body2">Пауза доступна в активном режиме.</Typography>
              )}
              <Button
                variant="outlined"
                disabled={data.mode !== 'active'}
                onClick={() => save({ kind: 'pause' })}
              >
                Пауза на 15 минут
              </Button>
            </>
          )}
          <Button
            color="warning"
            onClick={() =>
              save(
                { kind: 'disableAutonomous' },
                'Отключить самостоятельные реплики без срока? Пенёк перестанет начинать разговоры. Пауза не закончится сама.',
              )
            }
          >
            Отключить постоянно
          </Button>
        </>
      )}
      <Divider />
      <details>
        <summary>Почему ты так ответил?</summary>
        <Typography sx={{ whiteSpace: 'pre-wrap', mt: 1 }}>
          {data.explanation ?? 'В этой беседе нет доступной сводки доставленного ответа.'}
        </Typography>
      </details>
    </Stack>
  );
}
