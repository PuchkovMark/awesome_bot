import { useDraftCompletion } from './useDraftCompletion';
import { useRef, useState, type Ref } from 'react';
import { Alert, Button, Stack, TextField, Typography } from '@mui/material';
import type { EditorProps } from './useControlCommand';
export function Questions({
  data,
  save,
  heading,
}: {
  heading?: Ref<HTMLHeadingElement>;
  data: Pick<EditorProps['data'], 'questions' | 'token'>;
  save: EditorProps['save'];
}) {
  const [draft, set] = useState<{ lines: string[]; token: string }>();
  const saved = useDraftCompletion(draft, () => set(undefined));
  const lines = draft?.lines ?? data.questions;
  const fields = useRef<HTMLDivElement>(null);
  const invalid = lines.findIndex((line) => !line.trim());
  const bytes = new TextEncoder().encode(lines.join('\n')).length;
  const edit = (lines: string[]) => set({ lines, token: draft?.token ?? data.token });
  const move = (from: number, to: number) => {
    const next = lines.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    edit(next);
  };
  return (
    <Stack spacing={1.5} ref={fields} data-unsaved={!!draft}>
      <Typography tabIndex={-1} component="h2" ref={heading} variant="h6">
        Вопросы анкеты · {lines.length}
      </Typography>
      {draft && (
        <Stack
          className="question-actions"
          direction="row"
          useFlexGap
          sx={{
            borderBottom: 1,
            borderColor: 'divider',
            bgcolor: 'background.paper',
            py: 1,
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 1,
          }}
        >
          <Button
            variant="contained"
            disabled={!lines.length || bytes > 4000 || invalid !== -1 || draft.token !== data.token}
            onClick={() =>
              save(
                { kind: 'questions', lines },
                lines.length === 1 && data.questions.length > 1
                  ? 'Заменить все вопросы (' + data.questions.length + ') одним?'
                  : undefined,
                draft.token,
                saved,
              )
            }
          >
            Сохранить вопросы
          </Button>
          <Button onClick={() => set(undefined)}>Сбросить ввод</Button>
          <Typography color={bytes > 4000 ? 'error' : 'text.secondary'} variant="body2">
            {bytes} / 4000 байт
          </Typography>
          {invalid !== -1 && (
            <Button
              color="error"
              onClick={() => fields.current?.querySelectorAll('input')[invalid]?.focus()}
            >
              Заполнить вопрос {invalid + 1}
            </Button>
          )}
          {!lines.length && <Typography>Добавьте хотя бы один вопрос.</Typography>}
          {bytes > 4000 && (
            <Typography color="error">Сократите вопросы на {bytes - 4000} байт.</Typography>
          )}
          {draft.token !== data.token && (
            <Button
              color="warning"
              onClick={() =>
                fields.current?.querySelector('details')?.scrollIntoView({ block: 'center' })
              }
            >
              Сравнить изменения
            </Button>
          )}
        </Stack>
      )}
      {lines.map((line, i) => (
        <Stack
          key={i}
          spacing={0.5}
          className="question-line"
          onFocus={(e) => {
            if (e.target.matches(':focus-visible')) e.target.scrollIntoView?.({ block: 'nearest' });
          }}
        >
          <TextField
            label={'Вопрос ' + (i + 1)}
            value={line}
            error={!line.trim()}
            onChange={(e) => edit(lines.map((l, j) => (i === j ? e.target.value : l)))}
          />
          <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
            <Button
              size="small"
              aria-label={'Поднять вопрос ' + (i + 1)}
              disabled={!i}
              onClick={() => move(i, i - 1)}
            >
              ↑
            </Button>
            <Button
              size="small"
              aria-label={'Опустить вопрос ' + (i + 1)}
              disabled={i === lines.length - 1}
              onClick={() => move(i, i + 1)}
            >
              ↓
            </Button>
            <Button size="small" onClick={() => edit(lines.filter((_, j) => i !== j))}>
              Удалить
            </Button>
          </Stack>
        </Stack>
      ))}
      <Button variant="outlined" onClick={() => edit([...lines, ''])}>
        Добавить вопрос
      </Button>
      <Typography color={bytes > 4000 ? 'error' : 'text.secondary'}>
        {bytes} / 4000 байт UTF-8
      </Typography>
      {draft && (
        <>
          <Typography>Есть несохранённые правки</Typography>
          {data.token !== draft.token && (
            <Alert severity="warning">
              <details>
                <summary>Текущая версия изменилась</summary>
                {data.questions.join(' · ')}
              </details>
              <Button onClick={() => set({ lines, token: data.token })}>
                Сравнил, оставить черновик
              </Button>
            </Alert>
          )}
        </>
      )}
    </Stack>
  );
}
