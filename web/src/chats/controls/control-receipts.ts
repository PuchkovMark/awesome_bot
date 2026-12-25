import { type CabinetTarget, vkId } from '../../../../src/contracts/cabinet-bot';
import {
  type ControlAction,
  integer,
  record,
  text,
} from '../../../../src/contracts/cabinet-controls';
import type { Editor, View } from '../../shared/local-route';

export const actions = {
  poll: 'Публикация опроса',
  pollChange: 'Изменение опроса',
  reminder: 'Назначение напоминания',
  cancelReminder: 'Отмена отправки',
  grant: 'Выдача прав Пенька',
  remove: 'Снятие прав Пенька',
  ban: 'Бан',
  mute: 'Мут',
  kick: 'Исключение участника',
  lift: 'Снятие ограничения',
  clearHistory: 'Очистка истории',
  pin: 'Изменение закрепления',
  welcome: 'Изменение приветствия',
  questions: 'Изменение вопросов',
  greeting: 'Приветствие новичков',
  invitation: 'Приглашение к анкете',
  passport: 'Изменение паспорта',
  quietHours: 'Изменение тихих часов',
  pause: 'Пауза самостоятельных реплик',
  extend: 'Продление паузы',
  disableAutonomous: 'Отключение самостоятельных реплик',
  mode: 'Изменение режима',
  persona: 'Изменение персонажа',
  timezone: 'Изменение часового пояса',
} satisfies Record<ControlAction['kind'], string>;

const request = (v: unknown): v is string => text(v) && /^[a-zA-Z0-9_-]{16,48}$/.test(v);
const fields = {
  chatId: vkId,
  generation: integer,
  requestId: request,
  kind: (v: unknown): v is ControlAction['kind'] => text(v) && Object.hasOwn(actions, v),
  subject: text,
};
const valid = record(fields);
const numbered = record({
  ...fields,
  publication: (v): v is number | string =>
    (integer(v) && v > 0) || (text(v) && /^[А-Я]+$/u.test(v)),
});
export function publicationLabel(number: number | string) {
  return typeof number === 'number' ? '№' + number : '«' + number + '»';
}

// Прежние квитанции не содержат сведений об очерёдности отправки.
function letter(index: number): string {
  const alphabet = 'АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЭЮЯ';
  const prefix = index < alphabet.length ? '' : letter(Math.floor(index / alphabet.length) - 1);
  return prefix + alphabet[index % alphabet.length];
}
export type ControlReceipt = CabinetTarget & {
  kind: ControlAction['kind'] | null;
  requestId: string;
  subject: string;
  otherList?: true;
  cancellation?: string;
  publication?: number | string;
};

// У старых операций для одной отправки может остаться несколько разных запросов.
// Метка существует только в открытом списке и не зависит от выбранного фильтра.
function labelCancellations(rows: ControlReceipt[]) {
  const groups = new Map<string, ControlReceipt[]>();
  for (const row of rows) {
    if (row.kind !== 'cancelReminder') continue;
    const key = row.chatId + '/' + row.subject;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.requestId.localeCompare(b.requestId));
    group.forEach((row, index) => {
      row.cancellation = letter(index);
    });
  }
}

// Текст опроса, ответы, билет и имя человека не нужны для сверки.
export function subject(action: ControlAction, form?: string) {
  if ('user' in action) return action.user;
  switch (action.kind) {
    case 'poll':
      return form ?? action.kind;
    case 'pollChange':
      return 'poll/' + action.id;
    case 'cancelReminder':
      return action.source + '/' + action.id;
    case 'reminder':
      return 'draft/' + (action.draft?.id ?? 0);
    case 'passport':
      return action.section;
    case 'extend':
    case 'disableAutonomous':
      return 'pause';
    default:
      return action.kind;
  }
}

// Если браузер запретил хранилище, переход между разделами всё ещё возможен.
const fallback = new Map<string, string | null>();
function keys() {
  const result = new Set(fallback.keys());
  try {
    for (const key of Object.keys(sessionStorage)) result.add(key);
  } catch {
    /* Доступна только память документа. */
  }
  return result;
}
function get(key: string) {
  if (fallback.has(key)) return fallback.get(key);
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function put(key: string, value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
    fallback.delete(key);
  } catch {
    fallback.set(key, value);
  }
}

export function matches(row: ControlReceipt, target: CabinetTarget, object: string) {
  return (
    row.chatId === target.chatId &&
    row.generation === target.generation &&
    row.subject === object &&
    (!row.otherList || ('mine' in target && target.mine === true))
  );
}

export function controlReceipts(
  view: View,
  chat: CabinetTarget | undefined,
  section: Editor | 'mine',
) {
  const root = view === 'owner' ? 'owner-control/' : 'control/';
  const area = (target?: CabinetTarget) =>
    root + (target ? target.chatId + '/' + target.generation : 'mine');
  const legacy = area(chat);
  const prefix = legacy + '/' + section + '/';
  const counter = legacy + '/publication';
  function nextPublication() {
    const previous = Number(get(counter));
    return integer(previous) ? previous + 1 : 1;
  }
  const schedule = section === 'reminders' || section === 'mine';
  function alternate(row: ControlReceipt) {
    if (!schedule || row.kind !== 'cancelReminder' || !row.subject.startsWith('group/')) return;
    return (chat ? area() + '/mine/' : area(row) + '/reminders/') + row.requestId;
  }
  function read() {
    const rows = new Map<string, ControlReceipt>();
    const old = get(legacy);
    if (old) {
      const [requestId, chatId, generation] = old.split('/');
      const target = chat ?? { chatId, generation: Number(generation) };
      if (request(requestId) && vkId(target.chatId) && integer(target.generation))
        rows.set(requestId, {
          chatId: target.chatId,
          generation: target.generation,
          requestId,
          kind: null,
          subject: '',
        });
    }
    for (const key of keys()) {
      if (!key.startsWith(schedule ? root : prefix)) continue;
      const raw = get(key);
      if (!raw) continue;
      let row: unknown;
      try {
        row = JSON.parse(raw);
      } catch {
        continue;
      }
      if (
        !(valid(row) || (numbered(row) && row.kind === 'poll')) ||
        (chat && (row.chatId !== chat.chatId || row.generation !== chat.generation))
      )
        continue;
      if (key === prefix + row.requestId) rows.set(row.requestId, row);
      else if (key === alternate(row) && !rows.has(row.requestId))
        rows.set(row.requestId, { ...row, otherList: true });
    }
    const all = [...rows.values()];
    if (schedule) labelCancellations(all);
    if (section !== 'polls') return all;
    const used = new Set(all.map((r) => r.publication));
    let index = 0;
    for (const row of all) {
      if (row.kind !== 'poll' || row.publication) continue;
      while (used.has(letter(index))) index++;
      row.publication = letter(index++);
    }
    const order = (row: ControlReceipt) =>
      typeof row.publication === 'number' ? row.publication : 0;
    return all.sort((a, b) => order(a) - order(b));
  }
  function write(row: ControlReceipt, complete: boolean) {
    const key = prefix + row.requestId;
    if (!complete) {
      if (typeof row.publication === 'number') put(counter, String(row.publication));
      return put(key, JSON.stringify(row));
    }
    put(row.kind ? key : legacy, null);
    const other = alternate(row);
    if (other) put(other, null);
  }
  return { read, write, nextPublication };
}

export function clearControlReceipts() {
  fallback.clear();
  for (const key of keys())
    if (key.startsWith('control/') || key.startsWith('owner-control/')) put(key, null);
}
