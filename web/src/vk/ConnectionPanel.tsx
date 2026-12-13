import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { ThemeProvider } from '@mui/material/styles';
import { createRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useCabinetTheme } from '../shared/theme/theme';

function ConnectionPanel({
  frame,
  continueInVk,
}: {
  frame: RefObject<HTMLIFrameElement | null>;
  continueInVk: () => void;
}) {
  return (
    <ThemeProvider theme={useCabinetTheme()}>
      <Paper
        className="mini-connection"
        component="section"
        elevation={4}
        aria-label="Подключение к кабинету"
      >
        <Typography component="h2" variant="h5">
          Подключение к кабинету
        </Typography>
        <Typography>
          Если Tuna покажет кнопку «Посетить», нажмите её, чтобы продолжить внутри VK.
        </Typography>
        <iframe ref={frame} title="Соединение с сервером кабинета" referrerPolicy="no-referrer" />
        <Typography>Если кнопка «Посетить» появляется снова, продолжите в этом окне.</Typography>
        <Button variant="contained" onClick={continueInVk}>
          Продолжить в этом окне VK
        </Button>
      </Paper>
    </ThemeProvider>
  );
}
export function openConnectionPanel(continueInVk: () => void) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const frame = createRef<HTMLIFrameElement>();
  flushSync(() => root.render(<ConnectionPanel frame={frame} continueInVk={continueInVk} />));
  return {
    frame: frame.current!,
    hide: () => {
      host.hidden = true;
    },
    remove: () => {
      root.unmount();
      host.remove();
    },
  };
}
