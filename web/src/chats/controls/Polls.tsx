import { deadlineLabel, pastDeadline, futureHint } from './deadline';
import { useDraftCompletion } from './useDraftCompletion';
import { canLeaveControls } from './navigation';
import { DraftEditor, useDraftBackup, type PollDraft } from './useEditorDraft';
import { useContext, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { ControlReceipt } from './control-receipts';
import type { EditorProps } from './useControlCommand';
export function Polls({
  data,
  save,
  closed,
  page,
  receipts,
  onFilter,
  turn,
  read,
  retry,
  selected,
}: EditorProps & {
  closed: boolean;
  page: number;
  receipts: ControlReceipt[];
  read: { data?: unknown; error?: Error; refreshing?: boolean };
  retry: () => void;
  selected: string | undefined;
  onFilter: (value: boolean) => void;
  turn: (id?: number) => void;
}) {
  const editor = useContext(DraftEditor);
  const [restored] = useState(editor?.draft?.kind === 'poll' ? editor.draft : undefined);
  const [form, open] = useState<PollDraft | undefined>(restored);
  const { compose, title = '', variants = '', at = '', consent = false } = form ?? {};
  const posted = receipts.some((row) => row.kind === 'poll' && row.subject === compose);
  const dirty = !posted && !!(title || variants || at || consent);
  useDraftBackup(dirty ? form : undefined);
  const stale = form && !posted && (form.mode !== data.pollMode || form.zone !== data.timezone);
  const published = useDraftCompletion(form, () => {
    open(undefined);
    onFilter(false);
  });
  const ready = !!read.data;
  const failed = !!read.error && !read.refreshing;
  const loading = !ready && !failed;
  const list = useRef<HTMLDivElement>(null);
  const [height, reserve] = useState(0);
  const subject = closed ? 'завершённые опросы' : 'открытые опросы';
  const [pending, set] = useState<Record<number, string>>({});
  function leavePage() {
    if (Object.values(pending).some(Boolean) && !canLeaveControls()) return false;
    if (ready) reserve(list.current?.offsetHeight ?? 0);
    set({});
    return true;
  }
  function changePage(id?: number) {
    if (!leavePage()) return;
    list.current?.focus({ preventScroll: true });
    list.current?.scrollIntoView?.({ block: 'start' });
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
            if (leavePage()) onFilter(e.target.value === 'closed');
          }}
        >
          <MenuItem value="open">Открытые</MenuItem>
          <MenuItem value="closed">Завершённые</MenuItem>
        </TextField>
        {(form || data.pollMode !== 'unavailable') && (
          <Button
            variant={compose ? 'text' : 'contained'}
            onClick={() => {
              if (dirty && !canLeaveControls()) return;
              open(
                form
                  ? undefined
                  : {
                      kind: 'poll',
                      compose: crypto.randomUUID(),
                      title: '',
                      variants: '',
                      at: '',
                      consent: false,
                      mode: data.pollMode,
                      zone: data.timezone,
                    },
              );
            }}
          >
            {compose ? 'Закрыть форму' : 'Новый опрос'}
          </Button>
        )}
      </Stack>
      {data.pollMode === 'unavailable' && (
        <Alert severity="info">Публикация опросов сейчас недоступна.</Alert>
      )}
      {form && (
        <Stack spacing={2} data-unsaved={dirty}>
          {form === restored && (
            <Alert severity="success" role="status">
              Черновик восстановлен
            </Alert>
          )}
          {stale && (
            <Alert severity="warning">
              {form.zone !== data.timezone
                ? 'Часовой пояс изменился с ' +
                  form.zone +
                  ' на ' +
                  data.timezone +
                  '. Проверьте срок.'
                : 'Условия голосования изменились. Проверьте способ голосования.'}
              {data.pollMode !== 'unavailable' && (
                <Button
                  onClick={() =>
                    open({ ...form, mode: data.pollMode, zone: data.timezone, consent: false })
                  }
                >
                  Параметры проверены
                </Button>
              )}
            </Alert>
          )}
          <TextField
            slotProps={{ input: { readOnly: posted } }}
            autoFocus
            label="Вопрос"
            value={title}
            onChange={(e) => open({ ...form, title: e.target.value })}
            helperText="До 200 символов"
            error={[...title].length > 200}
          />
          <TextField
            slotProps={{ input: { readOnly: posted } }}
            label="Варианты по одному в строке"
            multiline
            minRows={3}
            value={variants}
            onChange={(e) => open({ ...form, variants: e.target.value })}
            helperText="От 2 до 9 разных вариантов, до 80 символов каждый"
            error={!!variants && !valid}
          />
          <TextField
            label={'Завершение · ' + data.timezone}
            type="datetime-local"
            error={past}
            helperText={past ? futureHint : 'Без даты опрос останется открытым'}
            value={at}
            onChange={(e) => open({ ...form, at: e.target.value })}
            slotProps={{ inputLabel: { shrink: true }, input: { readOnly: posted } }}
          />
          {data.pollMode === 'public' && (
            <FormControlLabel
              label="Кнопки недоступны. Согласен на открытое голосование номерами в чате"
              control={
                <Checkbox
                  disabled={posted || stale}
                  checked={!stale && consent}
                  onChange={(_, v) => open({ ...form, consent: v })}
                />
              }
            />
          )}
          <Button
            variant="contained"
            disabled={
              posted ||
              stale ||
              data.pollMode === 'unavailable' ||
              past ||
              !valid ||
              !title.trim() ||
              [...title].length > 200 ||
              (data.pollMode === 'public' && !consent)
            }
            onClick={() => {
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
                  published();
                },
                compose,
              );
            }}
          >
            Опубликовать опрос
          </Button>
        </Stack>
      )}

      <Stack
        ref={list}
        tabIndex={-1}
        role="region"
        aria-label="Список опросов"
        spacing={1.5}
        aria-busy={loading || !!read.refreshing}
        sx={{ minHeight: loading ? height : undefined }}
      >
        {failed && (
          <Alert severity="warning" role="status">
            {ready
              ? 'Не удалось обновить ' + subject + '. Показаны данные последней успешной загрузки.'
              : page > 1
                ? 'Не удалось загрузить страницу ' + page + '.'
                : 'Не удалось загрузить ' + subject + '.'}
            <Button
              onClick={() => {
                list.current?.focus({ preventScroll: true });
                retry();
              }}
            >
              Повторить
            </Button>
          </Alert>
        )}
        {loading && <Typography role="status">Загружаем опросы…</Typography>}
        {loading && height > 100 && (
          <Skeleton aria-hidden variant="rounded" animation={false} sx={{ flexGrow: 1 }} />
        )}
        {read.refreshing && <Typography role="status">Обновляем опросы…</Typography>}
        {ready && (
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
                              disabled={
                                failed ||
                                !pending[p.id] ||
                                pastDeadline(pending[p.id], data.timezone)
                              }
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
                          disabled={failed}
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
          </>
        )}
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap' }}>
          {page > 1 && <Button onClick={() => changePage()}>Предыдущая страница</Button>}
          {ready && data.polls.length > 25 && (
            <Button onClick={() => changePage(data.polls[24]!.id)}>Следующая страница</Button>
          )}
        </Stack>
      </Stack>
    </Stack>
  );
}
