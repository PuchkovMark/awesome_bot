import Typography from '@mui/material/Typography';

import type { Status } from './useCabinetWatch';

export function LiveStatus({ status }: { status: Status }) {
  if (status === 'manual') return null;
  return (
    <Typography component="span" variant="caption" color="text.secondary" className="live-status">
      <span aria-hidden="true" data-live={status === 'live' || status === 'votes'} />
      {status === 'onDemand'
        ? 'Обновите показатели вручную'
        : status === 'live'
          ? 'Показатели обновляются автоматически'
          : status === 'votes'
            ? 'Голоса обновляются автоматически'
            : status === 'retry'
              ? 'Восстанавливаем связь…'
              : 'Подключаем обновления…'}
    </Typography>
  );
}
