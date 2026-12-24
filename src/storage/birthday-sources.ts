import type { ConnectionScope, UserId } from '../contracts/index';
import {
  birthdayField,
  displayBirthday,
  parseBirthday,
  type Birthday,
} from '../core/birthdays/sources';
import { lifecycleBackend } from './lifecycle-store';
import { profileAdmitted } from './personal-data-store';
import { isQuestionnaireMember } from './questionnaire-input';
import { selectCurrentFacts, publiclyVisibleFact } from './profile-fact-selection';
import type { Storage } from './types';

type Choice = {
  user: UserId;
  day: number | null;
  month: number | null;
  hidden: number;
  skip: number;
  last: number;
};
export interface BirthdayEntry {
  skip: boolean;
  override?: Birthday;
  dates: Birthday[];
  origins: string[];
}
export function birthdaySources(storage: Storage) {
  const life = lifecycleBackend(storage);
  const columns = 'user_id AS user, day,month,hidden,skip,last_message AS last';
  return {
    update(scope: ConnectionScope, user: UserId, id: number, action: string, argument?: string) {
      return life.transaction(scope, (db) => {
        const now = Date.now();
        if (!isQuestionnaireMember(db, scope, user) || !profileAdmitted(db, scope, user, now))
          return 'Изменение профиля недоступно.';
        const event = db
          .prepare(
            "SELECT text FROM context_visible_messages WHERE id=? AND chat_id=? AND user_id=? AND sender_bot=0 AND role='user' AND forwarded_sources IS NULL",
          )
          .get(id, scope.chatId, user) as { text: string } | undefined;
        if (!event) return;
        const choice = db
          .prepare(
            'SELECT ' +
              columns +
              ' FROM birthday_choices WHERE chat_id=? AND generation=? AND user_id=?',
          )
          .get(scope.chatId, scope.generation, user) as Choice | undefined;
        if (choice && choice.last >= id) return;
        let day = choice?.day ?? null,
          month = choice?.month ?? null,
          hidden = choice?.hidden ?? 0,
          skip = choice?.skip ?? 0;
        let result;
        switch (action) {
          case 'birthdaySet': {
            const date = argument && parseBirthday(argument);
            if (!date) return 'Уточните день и месяц рождения, например 12 мая.';
            day = date.day;
            month = date.month;
            result = hidden
              ? 'Сохранил дату. Она остаётся скрытой.'
              : 'Запомнил ' + displayBirthday(date) + '. Дата видна в этой беседе.';
            break;
          }
          case 'birthdayHide':
            hidden = 1;
            result = 'Скрыл дату рождения из всех источников в этой беседе.';
            break;
          case 'birthdayShow':
            hidden = 0;
            result = 'Снова учитываю доступную дату в этой беседе.';
            break;
          case 'birthdayForget':
            day = null;
            month = null;
            result =
              'Удалил указанную здесь дату. Анкета, профиль и VK остаются отдельными источниками. Чтобы скрыть дату везде в этой беседе, скажите «Скрой мой день рождения».';
            break;
          case 'birthdayOptOut':
            skip = 1;
            result = 'Не буду поздравлять вас в этой беседе. Видимость даты сохранена.';
            break;
          case 'birthdayOptIn':
            skip = 0;
            result =
              'Снова могу поздравлять вас, если в беседе включены поздравления и дата доступна.';
            break;
          default:
            return;
        }
        db.prepare(
          `INSERT INTO birthday_choices(chat_id,generation,user_id,day,month,hidden,skip,updated_at,last_message)
 VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(chat_id,generation,user_id) DO UPDATE SET day=excluded.day,month=excluded.month,
 hidden=excluded.hidden,skip=excluded.skip,updated_at=excluded.updated_at,last_message=excluded.last_message`,
        ).run(scope.chatId, scope.generation, user, day, month, hidden, skip, now, id);
        return result;
      });
    },
    roster(scope: ConnectionScope) {
      return life.transaction(scope, (db) => {
        const choices = db
          .prepare('SELECT ' + columns + ' FROM birthday_choices WHERE chat_id=? AND generation=?')
          .all(scope.chatId, scope.generation) as Choice[];
        const byUser = new Map(choices.map((choice) => [choice.user, choice]));
        const users = db
          .prepare(
            `SELECT p.user_id FROM chat_participants p JOIN chats t ON t.chat_id=p.chat_id
 JOIN chat_connections c ON c.chat_id=p.chat_id AND c.generation=@generation AND c.state='active'
 WHERE p.chat_id=@chat AND t.enabled=1 AND p.status='present'
 AND NOT EXISTS(SELECT 1 FROM personal_profile_choices x WHERE x.chat_id=p.chat_id AND x.generation=@generation AND x.user_id=p.user_id)
 AND NOT EXISTS(SELECT 1 FROM personal_deletions d WHERE d.chat_id=p.chat_id AND d.generation=@generation AND d.user_id=p.user_id AND d.confirmed_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM participant_departures r WHERE r.chat_id=p.chat_id AND r.generation=@generation AND r.user_id=p.user_id AND (r.returned_at IS NULL OR r.needs_verification=1))`,
          )
          .pluck()
          .all({ chat: scope.chatId, generation: scope.generation }) as UserId[];
        const map = new Map<UserId, BirthdayEntry>();
        for (const user of users) {
          const choice = byUser.get(user);
          if (choice?.hidden) continue;
          map.set(user, {
            skip: !!choice?.skip,
            dates: [],
            origins: [],
            ...(choice?.day && choice.month
              ? { override: { day: choice.day, month: choice.month } }
              : {}),
          });
        }
        for (const fact of selectCurrentFacts(db, scope, { kind: 'roster' }, Date.now())) {
          const row = fact.row;
          if (!birthdayField(row.question ?? row.fieldKey)) continue;
          if (!publiclyVisibleFact(fact)) {
            map.delete(row.userId);
            continue;
          }
          if (fact.stale || row.sourceKind === 'admin') continue;
          const date = parseBirthday(row.value);
          const person = map.get(row.userId);
          if (date && person) {
            person.dates.push(date);
            person.origins.push(
              row.question
                ? 'анкета'
                : row.sourceKind === 'inferred'
                  ? 'сообщение в беседе'
                  : 'профиль',
            );
          }
        }
        return map;
      });
    },
  };
}
