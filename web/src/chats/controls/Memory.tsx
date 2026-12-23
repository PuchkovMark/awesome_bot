import { Button, Divider, Stack, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import type { EditorProps } from './useControlCommand';
export function Memory({ data, save }: EditorProps) {
  const [title, set] = useState('');
  return (
    <Stack spacing={2} data-unsaved={!!title}>
      <Typography>Забыть одну общую тему. Журнал и паспорт сохранятся.</Typography>
      <TextField
        helperText="Введите название целиком. Перед удалением Пенёк проверит, есть ли такая тема."
        label="Точное название темы"
        value={title}
        onChange={(e) => set(e.target.value)}
      />
      <Button
        color="error"
        variant="outlined"
        disabled={!title.trim()}
        onClick={() =>
          save(
            { kind: 'forget', title },
            'Забыть тему «' + title + '»? Это действие нельзя отменить.',
            undefined,
            () => set(''),
          )
        }
      >
        Проверить тему
      </Button>
      <Divider />
      <Typography variant="subtitle1">История Пенька · {data.history.count} записей</Typography>
      {!data.history.count && (
        <Typography color="text.secondary">В журнале нет записей для очистки.</Typography>
      )}
      <Typography>Новые сообщения после запроса сохранятся. Переписка в VK останется.</Typography>
      <Button
        color="error"
        disabled={!data.history.count}
        onClick={() =>
          save(
            { kind: 'clearHistory', ...data.history },
            'Очистить историю Пенька? Записей к удалению — ' +
              data.history.count +
              '. Переписка в VK сохранится. Отменить очистку нельзя.',
          )
        }
      >
        Очистить историю
      </Button>
    </Stack>
  );
}
