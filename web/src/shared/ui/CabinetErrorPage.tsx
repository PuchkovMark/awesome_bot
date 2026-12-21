import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function CabinetErrorPage({
  section,
  retry,
  children,
}: {
  section: string;
  retry: () => void;
  children?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [section]);
  return (
    <Paper component="section" variant="outlined" className="content-card cabinet-error">
      <Typography component="h2" variant="h5" ref={heading} tabIndex={-1}>
        Произошла ошибка
      </Typography>
      <p role="alert">Не удалось загрузить {section}. Попробуйте ещё раз.</p>
      <div className="control-fields">
        <Button variant="contained" onClick={retry}>
          Повторить
        </Button>
        {children}
      </div>
    </Paper>
  );
}
