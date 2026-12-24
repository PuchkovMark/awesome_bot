import { useId, useRef, useState } from 'react';
import { Alert, Button, Stack, TextField, Typography } from '@mui/material';
import type { EditorProps } from './useControlCommand';
import type { PassportSection } from '../../../../src/contracts/chat-passport';
export const names = {
  topic: 'Тема',
  rules: 'Правила',
  traditions: 'Традиции',
  glossary: 'Глоссарий',
  events: 'Важные события',
};
export function Passport({ data, save }: EditorProps) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const editorId = useId();
  const [section, choose] = useState<PassportSection>('rules');
  const [draft, set] = useState<{ value: string; revision: number }>();
  const entry = data.passport.find((row) => row.section === section)!;
  const value = draft?.value ?? entry.text ?? '';
  const bytes = new TextEncoder().encode(value).length;
  const stale = draft && draft.revision !== entry.revision;
  return (
    <Stack spacing={2} data-unsaved={!!draft}>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
        {data.passport.map((row) => (
          <Button
            key={row.section}
            aria-pressed={section === row.section}
            aria-controls={editorId}
            startIcon={section === row.section ? <span aria-hidden="true">✓</span> : undefined}
            variant={section === row.section ? 'contained' : 'outlined'}
            onClick={() => {
              if (section === row.section) return;
              if (!draft || window.confirm('Отбросить несохранённую правку?')) {
                set(undefined);
                choose(row.section);
              } else editor.current?.focus();
            }}
          >
            {names[row.section]}
          </Button>
        ))}
      </Stack>
      <TextField
        id={editorId}
        inputRef={editor}
        multiline
        minRows={6}
        label={names[section]}
        value={value}
        onChange={(e) =>
          set({ value: e.target.value, revision: draft?.revision ?? entry.revision })
        }
        error={bytes > 3000}
        helperText={
          bytes > 3000
            ? 'Сократите раздел на ' + (bytes - 3000) + ' байт.'
            : bytes + ' / 3000 байт UTF-8'
        }
      />
      {stale && (
        <Alert severity="warning">
          Новая версия{' '}
          <Typography sx={{ whiteSpace: 'pre-wrap' }}>{entry.text ?? 'Раздел очищен'}</Typography>
          <Button onClick={() => set({ value, revision: entry.revision })}>
            Сравнил, оставить черновик
          </Button>
        </Alert>
      )}
      {draft && <Typography>Есть несохранённые правки</Typography>}
      <Button
        variant="contained"
        disabled={!draft || !!stale || !value.trim() || bytes > 3000}
        onClick={() =>
          save(
            { kind: 'passport', section, value, revision: entry.revision },
            undefined,
            undefined,
            () => set(undefined),
          )
        }
      >
        Сохранить
      </Button>
      {draft && <Button onClick={() => set(undefined)}>Отмена</Button>}
      {entry.text && !draft && (
        <Button
          color="error"
          onClick={() =>
            save(
              { kind: 'passport', section, revision: entry.revision, value: null },
              {
                decision: 'Очистить раздел',
                text: 'Очистить раздел «' + names[section] + '»? Текст раздела будет удалён.',
              },
            )
          }
        >
          Очистить раздел
        </Button>
      )}
    </Stack>
  );
}
