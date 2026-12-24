import { Alert, Button, Stack, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import type { EditorProps } from './useControlCommand';
export function pinLink(link: string, chat: string) {
  try {
    const url = new URL(link);
    if (
      url.protocol !== 'https:' ||
      !['vk.com', 'vk.ru', 'm.vk.com'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    )
      return;
    const target = chat.slice(3);
    const id = url.searchParams.get('cmid');
    if (!id || !/^[1-9]\d{0,9}$/.test(id) || url.searchParams.getAll('cmid').length !== 1) return;
    if (url.pathname === '/im/convo/' + target && !url.searchParams.has('sel')) return id;
    if (
      url.pathname === '/im' &&
      url.searchParams.getAll('sel').length === 1 &&
      url.searchParams.get('sel') === 'c' + (Number(target) - 2000000000)
    )
      return id;
  } catch {
    return;
  }
}
export function Pins({
  data,
  save,
  chat,
  lookup,
  checked,
  waiting,
}: {
  chat: string;
  checked: string | undefined;
  waiting: boolean;
  lookup: (id: string | undefined) => void;
} & EditorProps) {
  const [link, set] = useState('');
  const { known, current, requests, preview, canPin } = data.pin;
  const id = pinLink(link.trim(), chat);
  const verified = !waiting && !!id && id === checked;
  function row(item: NonNullable<typeof preview>, prompt: string | null, manual: boolean) {
    const label =
      '№' +
      item.number +
      ' · ' +
      item.author +
      ' · ' +
      new Date(item.at).toLocaleString('ru', { timeZone: data.timezone }) +
      ' ' +
      data.timezone;
    const input = {
      kind: 'pin',
      hash: item.hash,
      target: item.number,
      previous: current,
      prompt,
    } as const;
    return (
      <Stack key={prompt} spacing={1}>
        <Typography>{label}</Typography>
        <Button
          variant="outlined"
          disabled={!known || (!manual && !canPin)}
          onClick={() =>
            save(
              { ...input, decision: manual ? 'manual' : 'pin' },
              {
                decision: manual
                  ? 'Согласовать снятие'
                  : current
                    ? 'Заменить закрепление'
                    : 'Закрепить сообщение',
                text:
                  (manual
                    ? 'Согласовать ручное снятие в VK?'
                    : 'Закрепить это сообщение' + (current ? ' вместо №' + current : '') + '?') +
                  '\n' +
                  label,
              },
              undefined,
              () => {
                if (prompt === null) {
                  set('');
                  lookup(undefined);
                }
              },
            )
          }
        >
          {manual ? 'Согласовать снятие' : 'Подтвердить закрепление'}
        </Button>
        {prompt && (
          <Button
            onClick={() =>
              save(
                { ...input, decision: 'decline' },
                'Отклонить запрос по сообщению ' + label + '?',
              )
            }
          >
            Отклонить
          </Button>
        )}
      </Stack>
    );
  }
  return (
    <Stack spacing={1.5}>
      <Typography variant="h6">Закреплённое сообщение</Typography>
      <Alert severity={known ? 'info' : 'warning'}>
        {!known
          ? 'Не удалось проверить закреп в VK.'
          : current
            ? 'Сейчас закреплено сообщение №' + current
            : 'В VK нет закреплённого сообщения.'}
      </Alert>
      <TextField
        label="Ссылка на сообщение VK"
        data-unsaved={!!link}
        value={link}
        onChange={(e) => {
          set(e.target.value);
          if (checked) lookup(undefined);
        }}
        error={!!link && !id}
        helperText={
          link && !id
            ? 'Ссылка неверна или ведёт в другую беседу. Скопируйте ссылку на сообщение из этой беседы.'
            : 'Вставьте ссылку на сообщение из этой беседы.'
        }
      />
      <Button onClick={() => lookup(id)} disabled={!id || waiting}>
        {waiting ? 'Проверяем сообщение…' : 'Проверить сообщение'}
      </Button>
      {verified && (!preview || id !== preview.number) && (
        <Alert severity="warning">
          Не удалось найти доступное сообщение. Проверьте ссылку и доступ Пенька в VK.
        </Alert>
      )}
      {verified && id === preview?.number && !canPin && current !== id && (
        <Alert severity="info">У Пенька нет права закреплять сообщения в VK.</Alert>
      )}
      {preview &&
        ((!link && !checked && preview.number === current) ||
          (verified && id === preview.number)) &&
        row(preview, null, current === preview.number)}
      {requests.length > 0 && <Typography variant="subtitle1">Запросы из чата</Typography>}
      {requests.map((r) => row(r.source, r.prompt, r.remove))}
    </Stack>
  );
}
