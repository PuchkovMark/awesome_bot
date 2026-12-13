import { createRoot } from 'react-dom/client';
import CssBaseline from '@mui/material/CssBaseline';
import { StyledEngineProvider, ThemeProvider } from '@mui/material/styles';
import './style.css';
import { Cabinet } from './app/Cabinet';
import { useCabinetTheme } from './shared/theme/theme';
import type { CabinetClient } from './shared/api';

function App({ client }: { client: CabinetClient }) {
  const theme = useCabinetTheme();
  return (
    <StyledEngineProvider injectFirst>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <Cabinet client={client} />
      </ThemeProvider>
    </StyledEngineProvider>
  );
}
export function renderCabinet(client: CabinetClient) {
  createRoot(document.getElementById('root')!).render(<App client={client} />);
}
