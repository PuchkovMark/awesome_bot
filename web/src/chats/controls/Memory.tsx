import { Button, Stack, Typography } from '@mui/material';
import type { EditorProps } from './useControlCommand';
export function Memory({
  data,
  save,
  current = data.history.count,
}: EditorProps & { current?: number }) {
  return (
    <Stack spacing={2}>
      <Typography variant="subtitle1">Записей в истории Пенька — {current}</Typography>
      {current !== data.history.count && (
        <Typography>
          Для очистки выбрано записей · {data.history.count}. Обновите историю, чтобы выбрать
          текущие записи.
        </Typography>
      )}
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
              data.history.count.toLocaleString('ru-RU') +
              '. Новые сообщения после запроса и переписка в VK сохранятся. Отменить очистку нельзя.',
          )
        }
      >
        Очистить историю
      </Button>
    </Stack>
  );
}
