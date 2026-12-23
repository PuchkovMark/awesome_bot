import IconButton from '@mui/material/IconButton';
import SvgIcon from '@mui/material/SvgIcon';
export function RefreshButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconButton aria-label={label} title={label} onClick={onClick} color="primary" size="medium">
      <SvgIcon fontSize="small">
        <path d="M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 7.93 9h-2.02A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4z" />
      </SvgIcon>
    </IconButton>
  );
}
