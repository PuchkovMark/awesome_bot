import { Alert, Button } from '@mui/material';
import type { ReactNode } from 'react';
import type { useCabinetWatch } from './useCabinetWatch';

export function AccessGate({
  watch,
  children,
  back,
}: {
  watch: ReturnType<typeof useCabinetWatch>;
  children?: ReactNode;
  back?: () => void;
}) {
  const { access, retry } = watch;
  if (access === 'denied') return null;
  if (access === 'failed' || access === 'schedule')
    return (
      <Alert severity="warning" role="alert">
        {access === 'schedule' ? 'Доступ к беседам изменился.' : 'Не удалось проверить доступ.'}
        <Button onClick={retry}>
          {access === 'schedule' ? 'Обновить расписание' : 'Повторить'}
        </Button>
        {back && <Button onClick={back}>К списку</Button>}
      </Alert>
    );
  const paused = access === 'paused' || access === 'checking';
  return (
    <>
      {paused && (
        <Alert severity="info" role="status">
          Проверяем доступ…
        </Alert>
      )}
      <div
        key={watch.identity}
        style={{ display: paused ? 'none' : 'contents' }}
        inert={paused}
        aria-hidden={paused}
        data-access-paused={paused || undefined}
      >
        {children}
      </div>
    </>
  );
}
