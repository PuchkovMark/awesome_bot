import { createTheme } from '@mui/material/styles';
import { useAppearance } from './appearance';

function createCabinetTheme(mode: 'light' | 'dark') {
  return createTheme({
    palette:
      mode === 'light'
        ? {
            mode,
            primary: { main: '#285f48' },
            secondary: { main: '#52675a' },
            error: { main: '#a23e31' },
            background: { default: '#f5f7f4', paper: '#ffffff' },
            text: { primary: '#1d3026', secondary: '#516458' },
            divider: '#dbe3dc',
          }
        : {
            mode,
            primary: { main: '#9ad8b0' },
            secondary: { main: '#b1c8b8' },
            error: { main: '#ffb4a8' },
            background: { default: '#121815', paper: '#1b241f' },
            text: { primary: '#e6efe8', secondary: '#adc0b3' },
            divider: '#3b4c40',
          },
    shape: { borderRadius: 12 },
    typography: {
      fontFamily: 'system-ui, Roboto, "Helvetica Neue", Arial, sans-serif',
      h4: { fontWeight: 650, lineHeight: 1.15, letterSpacing: '-0.025em' },
      h5: { fontWeight: 600, letterSpacing: '-0.015em' },
      h6: { fontWeight: 600, lineHeight: 1.35 },
      button: { fontWeight: 600, textTransform: 'none' },
    },
    components: {
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: { root: { minHeight: 40 } },
      },
      MuiPaper: { defaultProps: { elevation: 0 } },
      MuiToggleButton: { styleOverrides: { root: { textTransform: 'none', minHeight: 40 } } },
      MuiTab: { styleOverrides: { root: { textTransform: 'none', minWidth: 0 } } },
      MuiTableCell: {
        styleOverrides: { head: { fontWeight: 600, backgroundColor: 'var(--cabinet-subtle)' } },
      },
    },
  });
}
const themes = { dark: createCabinetTheme('dark'), light: createCabinetTheme('light') };
export function useCabinetTheme() {
  return themes[useAppearance()];
}
