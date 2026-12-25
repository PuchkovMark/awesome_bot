import { actions, publicationLabel, type ControlReceipt } from './control-receipts';
import { Alert, Button, Dialog, DialogActions, DialogTitle, DialogContent } from '@mui/material';
import { SectionAction } from '../../app/CabinetNavigation';
import { RefreshButton } from '../../shared/ui/RefreshButton';
import { useOverlayBack } from '../../shared/useOverlayBack';
import type { useControlCommand } from './useControlCommand';
export type Command = ReturnType<typeof useControlCommand>;
function receiptStatus(row: ControlReceipt, command: Command) {
  if (row.publication) {
    const label = publicationLabel(row.publication);
    if (command.sending === row.requestId) return 'Проверяем публикацию ' + label + '…';
    return 'Публикация ' + label + ' не подтверждена.';
  }
  return row.kind
    ? actions[row.kind] + ' · результат не подтверждён.'
    : 'Результат не подтверждён.';
}
export function CommandFeedback({
  title,
  command,
  retry,
  refreshLabel,
}: {
  title: string;
  command: Command;
  retry: () => void;
  refreshLabel: string;
}) {
  const pending = command.receipts.find((row) => row.requestId === command.notice?.requestId);
  useOverlayBack(!!command.prompt, () => command.confirm(false));
  return (
    <>
      <Dialog
        className="participant-dialog"
        aria-describedby="control-question"
        open={!!command.prompt}
        onClose={() => command.confirm(false)}
        slotProps={{ transition: { onExited: command.restoreFocus } }}
        aria-labelledby="confirm-control"
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle id="confirm-control" sx={{ overflowWrap: 'anywhere' }}>
          {title}
        </DialogTitle>
        <DialogContent
          id="control-question"
          sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
        >
          {command.prompt}
        </DialogContent>
        <DialogActions>
          <Button autoFocus onClick={() => command.confirm(false)}>
            {command.decision === 'Отменить отправку' ? 'Оставить напоминание' : 'Отмена'}
          </Button>
          <Button
            color={
              command.decision === 'Отменить отправку' ||
              [
                'Удалить сообщения',
                'Очистить раздел',
                'Завершить опрос',
                'Исключить один раз',
                'Забанить',
              ].includes(command.decision)
                ? 'error'
                : 'primary'
            }
            variant="contained"
            onClick={() => command.confirm(true)}
          >
            {command.decision}
          </Button>
        </DialogActions>
      </Dialog>
      <SectionAction>
        <RefreshButton label={refreshLabel} onClick={retry} />
      </SectionAction>
      {command.notice && !pending && (
        <Alert
          role="status"
          sx={{
            position: 'sticky',
            top: 'var(--cabinet-header-height,0px)',
            zIndex: 2,
            overflowWrap: 'anywhere',
          }}
          severity={command.notice.ok ? 'success' : 'warning'}
        >
          {command.notice.text}
        </Alert>
      )}
      {command.receipts
        .filter(
          (row) =>
            row.kind !== 'cancelReminder' &&
            (row.requestId !== command.sending || (row.publication && command.checking)),
        )
        .map((row) => (
          <Alert
            key={row.requestId}
            role="status"
            severity={pending === row ? 'warning' : 'info'}
            slotProps={{
              message: { sx: { overflow: 'visible', minWidth: 0, overflowWrap: 'anywhere' } },
            }}
          >
            {receiptStatus(row, command)}
            {!row.publication && command.receipts.length > 1 && ' · ' + row.requestId.slice(-6)}
            {pending === row && <div>{command.notice?.text}</div>}
            <div style={{ marginTop: 6 }}>
              <Button disabled={command.busy} onClick={() => command.check(row)}>
                {row.publication
                  ? 'Сверить публикацию ' + publicationLabel(row.publication)
                  : 'Сверить результат'}
              </Button>
              {pending === row && <Button onClick={command.dismiss}>Свернуть</Button>}
            </div>
          </Alert>
        ))}
    </>
  );
}
