import { deadlineLabel, futureHint, pastDeadline } from './deadline';
import { useState } from 'react';
import {
  Checkbox,
  FormControlLabel,
  Alert,
  Button,
  Divider,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { EditorProps } from './useControlCommand';
export type RightsProps = {
  data: Pick<
    EditorProps['data'],
    'people' | 'complete' | 'moderation' | 'restrictions' | 'timezone'
  >;
  save: EditorProps['save'];
};
type Member = EditorProps['data']['people'][number];
const results = {
  unknown: 'Исключение не подтверждено',
  pending: 'Ожидается ответ VK',
  rejected: 'VK отказал в исключении',
  confirmed: 'Исключение подтверждено',
};
const name = { ban: 'Бан', mute: 'Мут' };
export function Restrictions({ data, save }: RightsProps) {
  if (!data.restrictions.length) return null;
  const date = new Intl.DateTimeFormat('ru', {
    timeZone: data.timezone,
    dateStyle: 'short',
    timeStyle: 'short',
  });
  return (
    <Stack spacing={1}>
      <Typography variant="h6">Действующие ограничения</Typography>
      {data.restrictions.map((r) => {
        const label = [data.people.find((m) => m.user === r.user)?.name, r.user]
          .filter(Boolean)
          .join(' · ');
        const until =
          r.until === null
            ? 'до ручного снятия'
            : 'до ' + date.format(r.until) + ' (' + data.timezone + ')';
        return (
          <Stack key={r.revision} spacing={0.5} sx={{ alignItems: 'start' }}>
            <Typography sx={{ fontWeight: 600 }}>{label}</Typography>
            <Typography>
              {name[r.kind]} {until}
            </Typography>
            {r.kind === 'ban' && <Typography variant="body2">{results[r.outcome]}</Typography>}
            {r.kind === 'mute' && r.outcome !== 'confirmed' && (
              <Alert severity="warning">
                {r.outcome === 'rejected'
                  ? 'Мут действует, но Пенёк не смог удалить сообщение. Проверьте права сообщества.'
                  : 'Мут действует, удаление сообщения не подтверждено.'}
              </Alert>
            )}
            <Button
              onClick={() =>
                save(
                  { kind: 'lift', user: r.user, revision: r.revision },
                  {
                    decision: 'Снять ' + name[r.kind].toLowerCase(),
                    text:
                      'Снять ' +
                      name[r.kind].toLowerCase() +
                      '?\n' +
                      label +
                      '\nСрок ограничения — ' +
                      until +
                      '.\n' +
                      (r.kind === 'ban'
                        ? 'Для возвращения понадобится приглашение или ссылка.'
                        : 'Новые сообщения останутся в беседе.'),
                  },
                )
              }
            >
              Снять {name[r.kind].toLowerCase()}
            </Button>
            <Divider flexItem />
          </Stack>
        );
      })}
    </Stack>
  );
}
export function RestrictMember({
  data,
  save,
  label,
  member,
}: RightsProps & { member: Member; label: string }) {
  const [at, setAt] = useState('');
  const [manual, chooseManual] = useState(false);
  const [zone, recordZone] = useState(data.timezone);
  function reset() {
    setAt('');
    chooseManual(false);
  }
  const changed = !!at && zone !== data.timezone;
  const past = pastDeadline(at, data.timezone);
  const needsTerm = !manual && (!at || changed || past);
  if (!data.moderation)
    return (
      <Alert severity="info">
        Связь с модерацией VK недоступна. Действующие ограничения можно снять.
      </Alert>
    );
  if (!member.mutable)
    return <Typography variant="body2">Для этого участника модерация недоступна.</Typography>;
  const { user } = member;
  const existing = data.restrictions.filter((r) => r.user === user);
  const term = !manual && at ? 'до ' + deadlineLabel(at, data.timezone) : 'до ручного снятия';
  return (
    <>
      <Divider />
      <Typography variant="subtitle1">Модерация</Typography>
      <Button
        color="error"
        variant="outlined"
        disabled={!member.kickable}
        onClick={() =>
          save(
            { kind: 'kick', user, at: null },
            'Исключить ' + label + ' один раз? Участник сможет вернуться.',
          )
        }
      >
        Исключить один раз
      </Button>
      {!member.kickable && (
        <Typography variant="body2">VK не разрешает Пеньку исключить этого участника.</Typography>
      )}
      <Stack spacing={1} data-unsaved={!!at || manual}>
        <FormControlLabel
          label="До ручного снятия"
          control={<Checkbox checked={manual} onChange={(_, value) => chooseManual(value)} />}
        />
        <TextField
          disabled={manual}
          label={'Окончание в ' + data.timezone}
          type="datetime-local"
          slotProps={{ inputLabel: { shrink: true } }}
          value={manual ? '' : at}
          onChange={(e) => {
            recordZone(data.timezone);
            setAt(e.target.value);
          }}
          error={!manual && (changed || past)}
          helperText={
            manual
              ? 'Срок не ограничен. Снять ограничение можно в этом разделе.'
              : past
                ? futureHint
                : changed
                  ? 'Часовой пояс изменился. Задайте время заново.'
                  : 'Укажите дату и время или выберите «До ручного снятия».'
          }
        />
      </Stack>
      <Typography variant="body2">
        Пенёк удаляет сообщения после отправки и повторно исключает участника после входа. Возможна
        задержка.
      </Typography>
      <Stack direction="row" spacing={1}>
        <Button
          color="warning"
          disabled={needsTerm || existing.some((r) => r.kind === 'mute')}
          onClick={() =>
            save(
              { kind: 'mute', user, at: manual ? null : at },
              'Включить мут для ' +
                label +
                ' ' +
                term +
                '? Сообщения будут удаляться после отправки. Возможна задержка.',
              undefined,
              reset,
            )
          }
        >
          Мут
        </Button>
        <Button
          color="error"
          disabled={needsTerm || !member.kickable || existing.some((r) => r.kind === 'ban')}
          onClick={() =>
            save(
              { kind: 'ban', user, at: manual ? null : at },
              'Забанить ' +
                label +
                ' ' +
                term +
                '? Пенёк исключит участника сейчас и при повторном входе. Возможна задержка.',
              undefined,
              reset,
            )
          }
        >
          Бан
        </Button>
      </Stack>
    </>
  );
}
