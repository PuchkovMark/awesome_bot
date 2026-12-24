import { deadlineLabel, pastDeadline, futureHint } from './deadline';
import { canLeaveControls } from './navigation';
import { useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { EditorProps } from './useControlCommand';
export function Polls({
  data,
  save,
  closed,
  previous,
  onFilter,
  turn,
  loading,
  selected,
}: EditorProps & {
  closed: boolean;
  previous: boolean;
  loading: boolean;
  selected: string | undefined;
  onFilter: (value: boolean) => void;
  turn: (id?: number) => void;
}) {
  const [compose, open] = useState(false);
  const [title, setTitle] = useState('');
  const [variants, edit] = useState('');
  const [consent, accept] = useState(false);
  const [at, schedule] = useState('');
  const [pending, set] = useState<Record<number, string>>({});
  function changePage(id?: number) {
    if (Object.values(pending).some(Boolean) && !canLeaveControls()) return;
    set({});
    turn(id);
  }
  const options = variants
    .split('\n')
    .map((v) => v.trim())
    .filter(Boolean);
  const past = pastDeadline(at, data.timezone);
  const valid =
    options.length >= 2 &&
    options.length <= 9 &&
    options.every((v) => [...v].length <= 80) &&
    new Set(options.map((o) => o.normalize('NFC').toLowerCase())).size === options.length;
  return (
    <Stack spacing={1.5}>
      <Stack
        direction="row"
        useFlexGap
        sx={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}
      >
        <TextField
          select
          size="small"
          label="Показать"
          value={closed ? 'closed' : 'open'}
          sx={{ minWidth: 170 }}
          onChange={(e) => {
            if (!Object.values(pending).some(Boolean) || canLeaveControls()) {
              set({});
              onFilter(e.target.value === 'closed');
            }
          }}
        >
          <MenuItem value="open">Открытые</MenuItem>
          <MenuItem value="closed">Завершённые</MenuItem>
        </TextField>
        {data.pollMode !== 'unavailable' && (
          <Button
            variant={compose ? 'text' : 'contained'}
            onClick={() => {
              if (compose && (title || variants || at || consent) && !canLeaveControls()) return;
              if (compose) {
                setTitle('');
                edit('');
                schedule('');
                accept(false);
              }
              open(!compose);
            }}
          >
            {compose ? 'Закрыть форму' : 'Новый опрос'}
          </Button>
        )}
      </Stack>
      {data.pollMode === 'unavailable' ? (
        <Alert severity="info">Публикация опросов сейчас недоступна.</Alert>
      ) : (
        compose && (
          <Stack spacing={2} data-unsaved={!!(title || variants || at || consent)}>
            <TextField
              autoFocus
              label="Вопрос"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              helperText="До 200 символов"
              error={[...title].length > 200}
            />
            <TextField
              label="Варианты по одному в строке"
              multiline
              minRows={3}
              value={variants}
              onChange={(e) => edit(e.target.value)}
              helperText="От 2 до 9 разных вариантов, до 80 символов каждый"
              error={!!variants && !valid}
            />
            <TextField
              label={'Завершение · ' + data.timezone}
              type="datetime-local"
              error={past}
              helperText={past ? futureHint : 'Без даты опрос останется открытым'}
              value={at}
              onChange={(e) => schedule(e.target.value)}
              slotProps={{ inputLabel: { shrink: true } }}
            />
            {data.pollMode === 'public' && (
              <FormControlLabel
                label="Кнопки недоступны. Согласен на открытое голосование номерами в чате"
                control={<Checkbox checked={consent} onChange={(_, v) => accept(v)} />}
              />
            )}
            <Button
              variant="contained"
              disabled={
                past ||
                !valid ||
                !title.trim() ||
                [...title].length > 200 ||
                (data.pollMode === 'public' && !consent)
              }
              onClick={() =>
                save(
                  { kind: 'poll', options, title, at: at || null, publicVote: consent },
                  'Опубликовать опрос для всех?\n' +
                    title +
                    '\n' +
                    options.join('\n') +
                    '\n' +
                    (data.pollMode === 'public'
                      ? 'Открытое голосование номерами в чате'
                      : 'Голосование кнопками') +
                    '\n' +
                    (at ? deadlineLabel(at, data.timezone) : 'Без срока'),
                  undefined,
                  () => {
                    open(false);
                    onFilter(false);
                    setTitle((current) => (current === title ? '' : current));
                    edit((current) => (current === variants ? '' : current));
                    schedule((current) => (current === at ? '' : current));
                    accept((current) => (current === consent ? false : current));
                  },
                )
              }
            >
              Опубликовать опрос
            </Button>
          </Stack>
        )
      )}

      {loading ? (
        <Typography role="status">Загружаем опросы…</Typography>
      ) : (
        <>
          {!data.polls.length && (
            <Typography color="text.secondary">
              {closed ? 'Завершённых опросов нет.' : 'Открытых опросов нет.'}
            </Typography>
          )}
          {data.polls.slice(0, 25).map((p) => {
            const total = p.counts.reduce((n, v) => n + v, 0);
            return (
              <Paper
                variant="outlined"
                sx={{ p: 2, borderColor: String(p.id) === selected ? 'primary.main' : undefined }}
                key={p.id}
              >
                <Stack spacing={1}>
                  <Typography variant="subtitle1">{p.title}</Typography>
                  <Typography>
                    {p.closed
                      ? 'Завершён'
                      : p.deadline
                        ? 'До ' +
                          new Date(p.deadline).toLocaleString('ru', { timeZone: data.timezone }) +
                          ' ' +
                          data.timezone
                        : 'Без срока'}{' '}
                    · Голосов {total}
                  </Typography>
                  {p.options.map((o, i) => {
                    const count = p.counts[i] ?? 0;
                    const percent = total ? Math.round((count * 100) / total) : 0;
                    return (
                      <div key={i}>
                        <Typography>
                          {o} · {count} ({percent} %)
                        </Typography>
                        <LinearProgress aria-label={o} variant="determinate" value={percent} />
                      </div>
                    );
                  })}
                  {!p.closed && (
                    <>
                      {p.mine && !p.deadline && (
                        <>
                          <TextField
                            label={'Срок · ' + data.timezone}
                            slotProps={{ inputLabel: { shrink: true } }}
                            type="datetime-local"
                            error={pastDeadline(pending[p.id], data.timezone)}
                            helperText={
                              pastDeadline(pending[p.id], data.timezone) ? futureHint : undefined
                            }
                            data-unsaved={!!pending[p.id]}
                            value={pending[p.id] ?? ''}
                            onChange={(e) => set({ ...pending, [p.id]: e.target.value })}
                          />
                          <Button
                            disabled={!pending[p.id] || pastDeadline(pending[p.id], data.timezone)}
                            onClick={() =>
                              save(
                                {
                                  kind: 'pollChange',
                                  id: p.id,
                                  revision: p.revision,
                                  at: pending[p.id]!,
                                },
                                'Установить срок для «' +
                                  p.title +
                                  '» — ' +
                                  deadlineLabel(pending[p.id]!, data.timezone) +
                                  '?',
                                undefined,
                                () => set((current) => ({ ...current, [p.id]: '' })),
                              )
                            }
                          >
                            Установить срок
                          </Button>
                        </>
                      )}
                      <Button
                        onClick={() =>
                          save(
                            { kind: 'pollChange', id: p.id, revision: p.revision, at: null },
                            {
                              text:
                                'Завершить опрос «' +
                                p.title +
                                '»? Новые голоса приниматься не будут.',
                              decision: 'Завершить опрос',
                            },
                          )
                        }
                      >
                        Завершить опрос
                      </Button>
                    </>
                  )}
                </Stack>
              </Paper>
            );
          })}

          <Stack direction="row">
            {previous && <Button onClick={() => changePage()}>Предыдущая страница</Button>}
            {data.polls.length > 25 && (
              <Button onClick={() => changePage(data.polls[24]!.id)}>Следующая страница</Button>
            )}
          </Stack>
        </>
      )}
    </Stack>
  );
}
