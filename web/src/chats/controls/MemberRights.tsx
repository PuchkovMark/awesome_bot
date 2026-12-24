import { canLeaveControls } from './navigation';
import { Restrictions, RestrictMember, type RightsProps } from './Restrictions';
import { CabinetSession } from '../../app/CabinetNavigation';
import { useContext, useState } from 'react';
import {
  Alert,
  Button,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';

const roles = {
  creator: 'Создатель',
  admin: 'Администратор',
  member: 'Участник',
  unknown: 'Роль не подтверждена',
};
const rights = {
  explicit: 'Администратор',
  protected: 'Защищённое назначение',
  revoked: 'Отозвано владельцем',
  none: 'Без назначения',
};
export function MemberRights({
  data,
  save,
  initialMember,
}: RightsProps & { initialMember?: string | undefined }) {
  const session = useContext(CabinetSession);
  const [query, search] = useState('');
  const [choice, select] = useState('');
  const selected = initialMember ?? choice;
  const [count, show] = useState(80);
  const member = data.people.find((p) => p.user === selected);
  const term = query
    .trim()
    .toLowerCase()
    .replace(/^id(?=\d)/, 'vk:');
  const filtered = initialMember
    ? []
    : data.people.filter((p) =>
        [p.name, p.user].some((value) => value?.toLowerCase().includes(term)),
      );
  const matches = new Set(filtered.map((p) => p.user));
  const restrictions = data.restrictions.filter(({ user }) =>
    selected ? user === selected : !term || matches.has(user) || user.toLowerCase().includes(term),
  );
  const label = member ? [member.name, member.user].filter(Boolean).join(' · ') : '';
  return (
    <Stack spacing={2}>
      <Alert severity="info">
        Здесь можно менять только права Пенька. Роль в беседе задаётся в VK.
      </Alert>
      {!data.complete && (
        <Alert severity="warning">
          Состав VK не подтверждён. Показаны известные участники и назначения.
        </Alert>
      )}
      {selected && !member && (
        <Alert severity="warning">
          Участник {selected} отсутствует в доступном составе. Проверьте действующие ограничения
          ниже.
        </Alert>
      )}
      {!initialMember && (
        <>
          <TextField
            label="Имя или ID участника"
            value={query}
            onChange={(e) => {
              if (!canLeaveControls()) return;
              show(80);
              search(e.target.value);
              select('');
            }}
          />
        </>
      )}
      {selected && !initialMember && (
        <Button
          onClick={() => {
            if (canLeaveControls()) {
              select('');
              search('');
            }
          }}
        >
          Все ограничения беседы
        </Button>
      )}
      {member && (
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Stack spacing={1}>
            <Typography variant="h6">{label}</Typography>
            {member.present && !initialMember && session?.openMember && (
              <Button onClick={() => session.openMember?.(member.user)}>
                Открыть карточку участника
              </Button>
            )}
            <Typography>Права Пенька — {rights[member.bot]}</Typography>
            <Typography>Роль в VK — {roles[member.role]}</Typography>
            <Restrictions data={{ ...data, restrictions }} save={save} />
            {!member.present && (
              <Typography color="text.secondary">Присутствие в VK не подтверждено.</Typography>
            )}
            {!member.canAssign && (
              <Typography color="text.secondary">
                {member.bot === 'protected'
                  ? 'Назначение защищено. Снять его из кабинета нельзя.'
                  : member.bot === 'revoked'
                    ? 'Права отозвал владелец.'
                    : 'Изменение прав для этого участника недоступно.'}
              </Typography>
            )}
            {member.bot === 'explicit' && member.canAssign && (
              <Button
                color="warning"
                onClick={() =>
                  save(
                    { kind: 'remove', user: member.user },
                    'Снять права администратора Пенька у ' +
                      label +
                      '? Это назначение больше не даст доступа к управлению беседой.',
                  )
                }
              >
                Снять права Пенька
              </Button>
            )}
            {member.bot === 'none' && (
              <Button
                disabled={!member.canAssign}
                variant="outlined"
                onClick={() =>
                  save(
                    { kind: 'grant', user: member.user },
                    'Назначить администратором Пенька — ' +
                      label +
                      '? Участник сможет управлять Пеньком в этой беседе.',
                  )
                }
              >
                Выдать права Пенька
              </Button>
            )}
            <RestrictMember
              key={member.user}
              member={member}
              data={data}
              label={label}
              save={save}
            />
          </Stack>
        </Paper>
      )}
      {!initialMember && (
        <>
          <List sx={{ maxHeight: 240, overflow: 'auto' }} aria-label="Участники беседы">
            {filtered.slice(0, count).map((p) => (
              <ListItemButton
                key={p.user}
                selected={selected === p.user}
                onClick={() => {
                  if (p.user !== selected && canLeaveControls()) select(p.user);
                }}
              >
                <ListItemText
                  primary={[p.name, p.user].filter(Boolean).join(' · ')}
                  secondary={'Пенёк — ' + rights[p.bot] + ' · VK — ' + roles[p.role]}
                />
              </ListItemButton>
            ))}
          </List>
          {!filtered.length && !restrictions.length && <Typography>Никого не нашли</Typography>}
          {filtered.length > count && (
            <Button onClick={() => show((n) => n + 80)}>
              Показать ещё · осталось {filtered.length - count}
            </Button>
          )}
        </>
      )}
      {!member && <Restrictions data={{ ...data, restrictions }} save={save} />}
    </Stack>
  );
}
