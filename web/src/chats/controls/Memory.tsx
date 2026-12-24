import { Button, Stack, Typography } from '@mui/material';
import type { EditorProps } from './useControlCommand';
export function Memory({ data, save }: EditorProps) {
  return (
    <Stack spacing={2}>
      <Typography variant="subtitle1">Записей в истории Пенька — {data.history.count}</Typography>
      <Typography color="text.secondary">
        {data.history.count
          ? 'Новые сообщения после запроса сохранятся. Переписка в VK останется.'
          : 'В журнале нет записей для очистки.'}
      </Typography>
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
