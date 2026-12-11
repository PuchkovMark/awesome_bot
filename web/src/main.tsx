import { createRoot } from 'react-dom/client';
import CssBaseline from '@mui/material/CssBaseline';
import { StyledEngineProvider, ThemeProvider } from '@mui/material/styles';
import './style.css';
import { Cabinet } from './Cabinet';
import { cabinetTheme } from './theme';
import type { CabinetClient } from './api';

export function renderCabinet(client: CabinetClient) {
  createRoot(document.getElementById('root')!).render(
    <StyledEngineProvider injectFirst>
      <ThemeProvider theme={cabinetTheme}>
        <CssBaseline />
        <Cabinet client={client} />
      </ThemeProvider>
    </StyledEngineProvider>,
  );
}
