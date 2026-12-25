import { DraftEditor, type PassportDraft } from './useEditorDraft';
import { useContext, useId, useRef, useState } from 'react';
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
  const session = useContext(DraftEditor);
  const [local, update] = useState<PassportDraft>();
  const { draft: current, change } = session ?? { draft: local, change: update };
  const draft = current?.kind === 'passport' ? current : undefined;
  const [section, choose] = useState<PassportSection>(draft?.section ?? 'rules');
  const [restored] = useState(draft);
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
                change(undefined);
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
          change({
            kind: 'passport',
            section,
            value: e.target.value,
            revision: draft?.revision ?? entry.revision,
          })
        }
        error={bytes > 3000}
        helperText={
          bytes > 3000
            ? 'Сократите раздел на ' + (bytes - 3000) + ' байт.'
            : bytes + ' / 3000 байт UTF-8'
        }
      />
      {draft && draft === restored && !stale && (
        <Alert severity="success" role="status">
          Черновик восстановлен
        </Alert>
      )}
      {stale && (
        <Alert severity="warning">
          Новая версия{' '}
          <Typography sx={{ whiteSpace: 'pre-wrap' }}>{entry.text ?? 'Раздел очищен'}</Typography>
          <Button
            onClick={() => change({ kind: 'passport', section, value, revision: entry.revision })}
          >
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
            () => change(undefined),
          )
        }
      >
        Сохранить
      </Button>
      {draft && <Button onClick={() => change(undefined)}>Отмена</Button>}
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
