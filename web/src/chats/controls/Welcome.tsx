import { useDraftCompletion } from './useDraftCompletion';
import { useRef, useState } from 'react';
import {
  Alert,
  Button,
  Divider,
  FormControlLabel,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { renderGreeting } from '../../../../src/core/greetings/text';
import type { EditorProps } from './useControlCommand';
import { Questions } from './Questions';

export function Welcome({ data, save }: EditorProps) {
  const [draft, set] = useState<{ text: string | null; token: string }>();
  const saved = useDraftCompletion(draft, () => set(undefined));
  const questions = useRef<HTMLHeadingElement>(null);
  const [sample, preview] = useState('one');
  const value = draft ? draft.text : data.welcomeText;
  const edit = (text: string | null) => set({ text, token: draft?.token ?? data.token });
  const result = renderGreeting({
    count: sample === 'group' ? 3 : 1,
    opening:
      sample === 'back'
        ? 'С возвращением!'
        : sample === 'group'
          ? 'Рады вас видеть!'
          : 'Добро пожаловать!',
    name: sample === 'anon' ? '' : 'Александра',
    custom: true,
    ...(value !== null && { template: value }),
    persona: data.personas.find((p) => p.id === data.persona)?.name ?? 'Пенёк',
    rules: data.passport.find((p) => p.section === 'rules')?.text ?? '',
    facts: sample === 'anon' ? [] : [{ fieldKey: 'Хобби', value: 'фотография' }],
  });
  const invalid = value !== null && (!value.trim() || value.length > 3500);
  return (
    <Stack spacing={2}>
      <Button
        sx={{ alignSelf: 'flex-start' }}
        onClick={() => {
          questions.current?.focus({ preventScroll: true });
          questions.current?.scrollIntoView?.({ block: 'start' });
        }}
      >
        К вопросам анкеты · {data.questions.length}
      </Button>
      <FormControlLabel
        label="Приветствовать новичков"
        control={
          <Switch
            checked={data.greeting}
            onChange={(_, enabled) => save({ kind: 'greeting', enabled })}
          />
        }
      />
      {data.legacyGreeting && !draft && (
        <Alert severity="info">
          Действует прежний шаблон. Перейти на стандартное приветствие можно кнопкой ниже.
          <Button onClick={() => edit(null)}>Использовать стандартное</Button>
        </Alert>
      )}
      <TextField
        select
        label="Приветствие"
        value={value === null ? 'standard' : 'custom'}
        onChange={(e) =>
          edit(e.target.value === 'standard' ? null : (data.welcomeText ?? 'Привет, {имя}!'))
        }
      >
        <MenuItem value="standard">
          {data.legacyGreeting && !draft ? 'Прежний шаблон' : 'Стандартное'}
        </MenuItem>
        <MenuItem value="custom">Свой текст</MenuItem>
      </TextField>
      {value !== null && (
        <TextField
          multiline
          minRows={3}
          label="Текст приветствия"
          value={value}
          error={invalid}
          onChange={(e) => edit(e.target.value)}
          helperText={
            invalid
              ? 'Введите от 1 до 3500 символов'
              : '{имя} · {приветствие} · {персонаж} · {правила} · {профиль}'
          }
        />
      )}
      {(!data.legacyGreeting || draft) && (
        <>
          <TextField
            select
            label="Предпросмотр"
            value={sample}
            onChange={(e) => preview(e.target.value)}
          >
            {Object.entries({
              one: 'Один человек',
              anon: 'Без имени',
              back: 'Вернулся',
              group: 'Несколько человек',
            }).map(([id, label]) => (
              <MenuItem value={id} key={id}>
                {label}
              </MenuItem>
            ))}
          </TextField>
          <Paper
            variant="outlined"
            sx={{ p: 2, borderLeft: 3, borderLeftColor: 'primary.main', whiteSpace: 'pre-wrap' }}
          >
            {result.text}
          </Paper>
          <Typography variant="caption" color="text.secondary">
            Это пример с вымышленными данными. Стандартное вступление может отличаться.
          </Typography>
          {result.fallback && (
            <Alert severity="warning">
              После подстановки текст пустой или длиннее 3500 символов. Бот использует обычное
              приветствие.
            </Alert>
          )}
        </>
      )}
      {draft && (
        <Stack data-unsaved="true" spacing={1}>
          <Typography>Есть несохранённые правки</Typography>
          {draft.token !== data.token && (
            <Alert severity="warning">
              Настройки изменились. Текущий текст — {data.welcomeText ?? 'стандартный'}
              <Button onClick={() => set({ ...draft, token: data.token })}>
                Сравнил, оставить черновик
              </Button>
            </Alert>
          )}
          <Button
            variant="contained"
            disabled={invalid || draft.token !== data.token}
            onClick={() => save({ kind: 'welcome', value }, undefined, draft.token, saved)}
          >
            Сохранить приветствие
          </Button>
          <Button onClick={() => set(undefined)}>Отмена</Button>
        </Stack>
      )}
      <Divider />
      <FormControlLabel
        label="Приглашать новичков заполнить анкету"
        control={
          <Switch
            checked={data.invitation}
            onChange={(_, enabled) => save({ kind: 'invitation', enabled })}
          />
        }
      />
      <Typography variant="body2">
        Команда /анкета останется доступной. Изменение вопросов действует только для новых анкет.
      </Typography>
      <Questions heading={questions} data={data} save={save} />
    </Stack>
  );
}
