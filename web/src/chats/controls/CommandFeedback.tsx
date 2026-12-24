import { Alert, Button, Dialog, DialogActions, DialogTitle, DialogContent } from '@mui/material';
import { SectionAction } from '../../app/CabinetNavigation';
import { RefreshButton } from '../../shared/ui/RefreshButton';
import { useOverlayBack } from '../../shared/useOverlayBack';
import type { useControlCommand } from './useControlCommand';
export type Command = ReturnType<typeof useControlCommand>;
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
  useOverlayBack(!!command.prompt, () => command.confirm(false));
  return (
    <>
      <Dialog
        className="participant-dialog"
        aria-describedby="control-question"
        open={!!command.prompt}
        onClose={() => command.confirm(false)}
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
      {command.notice && (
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
      {command.pending && !command.busy && (
        <Alert severity="info">
          {command.notice ? 'Есть неподтверждённый запрос.' : 'Результат не подтверждён.'}
          <Button onClick={command.check}>Сверить результат</Button>
          {command.notice && <Button onClick={command.dismiss}>Свернуть</Button>}
        </Alert>
      )}
    </>
  );
}
