import Typography from '@mui/material/Typography';

import type { Status } from './useCabinetWatch';

export function LiveStatus({ status }: { status: Status }) {
  return (
    <Typography component="span" variant="caption" color="text.secondary" className="live-status">
      <span aria-hidden="true" data-live={status === 'live'} />
      {status === 'live'
        ? 'Обновляется автоматически'
        : status === 'retry'
          ? 'Восстанавливаем связь…'
          : 'Подключаем обновления…'}
    </Typography>
  );
}
