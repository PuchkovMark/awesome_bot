import IconButton from '@mui/material/IconButton';
import SvgIcon from '@mui/material/SvgIcon';
import { useAppearance, setAppearance } from './appearance';

export function ThemeToggle() {
  const dark = useAppearance() === 'dark';
  const label = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
  return (
    <IconButton
      aria-label={label}
      title={label}
      onClick={() => setAppearance(dark ? 'light' : 'dark')}
      color="inherit"
    >
      <SvgIcon fontSize="small">
        {dark ? (
          <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
          </g>
        ) : (
          <path
            d="M20.5 14.6A8.65 8.65 0 0 1 9.4 3.5a8.8 8.8 0 1 0 11.1 11.1Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
        )}
      </SvgIcon>
    </IconButton>
  );
}
