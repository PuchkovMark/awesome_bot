import Alert from '@mui/material/Alert';

export function ReadWarning({
  read,
  section,
}: {
  read: { data?: unknown; error?: Error } | undefined;
  section: string;
}) {
  if (read?.data === undefined || !read.error) return null;
  return (
    <Alert severity="warning" role="status">
      Не удалось обновить {section}. Показаны данные последней успешной загрузки.
    </Alert>
  );
}
