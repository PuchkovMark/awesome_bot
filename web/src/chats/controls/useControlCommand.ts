import { useEffect, useRef, useState } from 'react';
import type {
  ControlAction,
  ControlState,
  ControlOutcome,
  OperationResult,
} from '../../../../src/contracts/cabinet-controls';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { Editor } from '../../shared/local-route';
import {
  controlReceipts,
  matches,
  publicationLabel,
  subject,
  type ControlReceipt,
} from './control-receipts';
import { CabinetError, type CabinetClient } from '../../shared/api';

const savedLabels: Partial<Record<ControlAction['kind'] | OperationResult['kind'], string>> = {
  cancelReminder: 'Отправка отменена.',
  reminder: 'Напоминание назначено.',
  poll: 'Опрос опубликован.',
  pollChange: 'Параметры опроса обновлены.',
  mute: 'Мут установлен.',
  restriction: 'Мут установлен.',
  lift: 'Ограничение снято.',
  ban: 'Бан установлен.',
  kick: 'Участник исключён.',
  clearHistory: 'История Пенька очищена.',
  passport: 'Раздел паспорта сохранён.',
  questions: 'Вопросы анкеты сохранены.',
  welcome: 'Приветствие сохранено.',
  quietHours: 'Тихие часы обновлены.',
  pause: 'Самостоятельные реплики на паузе.',
  extend: 'Пауза продлена.',
  disableAutonomous: 'Самостоятельные реплики отключены.',
  timezone: 'Часовой пояс изменён.',
  mode: 'Режим изменён.',
  persona: 'Персонаж изменён.',
  grant: 'Права Пенька выданы.',
  remove: 'Права Пенька сняты.',
};
const previousEdit: Partial<Record<ControlAction['kind'], string>> = {
  reminder: 'Предыдущее напоминание назначено.',
  welcome: 'Предыдущее приветствие сохранено.',
  questions: 'Предыдущий список вопросов сохранён.',
  quietHours: 'Предыдущий интервал сохранён.',
};
const labels = {
  tooLong: 'Сократите текст до 500 символов.',
  quota: 'У вас уже 10 активных напоминаний. Отмените одно из них в разделе «Мои напоминания».',
  silent: 'Пенёк молчит. Чтобы отправлять напоминания, смените режим в «Поведении Пенька».',
  invalidTime: 'Выберите будущее время в часовом поясе беседы.',
  noMention: 'В VK запретили упоминать всех. Проверьте права Пенька в беседе.',
  checkMention: 'Не удалось проверить права в VK. Повторите попытку позже.',
  rateLimited: 'Пенёк достиг лимита ответов за минуту. Повторите через минуту.',
  sending: 'Отправка уже началась. Отменить её нельзя.',
  deliveryUnknown: 'Не удалось уточнить доставку. Проверьте сообщения в VK.',
  finished: 'Это напоминание уже снято или выполнено. Расписание обновлено.',
  banFailed: 'Бан действует. VK отказал в исключении участника.',
  banUnknown: 'Бан действует. Исключение не подтверждено. Проверьте состав в VK.',
  manual:
    'Снятие согласовано. Откройте беседу в VK, снимите прежний закреп и нажмите «Обновить», чтобы проверить результат.',
  done: 'Изменения сохранены.',
  conflict: 'Данные изменились или время подтверждения истекло. Сверьте новую версию с черновиком.',
  invalid: 'Проверьте параметры и доступность действия.',
  unavailable: 'Действие временно недоступно.',
  working: 'Запрос ещё выполняется.',
  absent: 'Результат пока не найден. Проверьте состояние беседы.',
  unknown: 'Результат неизвестен. Проверьте состояние в VK.',
  rejected: 'VK отклонил действие.',
  prepared: 'Подтверждение не получено.',
};
const decisions: Partial<Record<ControlAction['kind'], string>> = {
  cancelReminder: 'Отменить отправку',
  reminder: 'Назначить',
  poll: 'Опубликовать',
  clearHistory: 'Удалить сообщения',
  grant: 'Выдать права Пенька',
  remove: 'Снять права Пенька',
  kick: 'Исключить один раз',
  ban: 'Забанить',
  mute: 'Включить мут',
};
type Completion = () => void | 'edited';
export type Save = (
  action: ControlAction,
  confirm?: string | { text: string; decision: string },
  expected?: string,
  success?: Completion,
  form?: string,
) => void;
export type EditorProps = { data: ControlState; save: Save };
export function useControlCommand(
  view: 'owner' | 'local',
  chat: CabinetTarget | undefined,
  client: CabinetClient,
  refresh: () => void,
  denied: (e: CabinetError) => void,
  section: Editor | 'mine',
) {
  const [store] = useState(() => controlReceipts(view, chat, section));
  const [receipts, setReceipts] = useState(store.read);
  useEffect(() => {
    // Закрепляем метки старых опросов до первой сверки.
    for (const row of receipts) if (typeof row.publication === 'string') store.write(row, false);
  }, [receipts, store]);
  const completions = useRef(new Map<string, Completion>());
  const lock = useRef(false);
  const [prompt, setPrompt] = useState<string>();
  const [decision, setDecision] = useState('Подтвердить');
  const resolveConfirmation = useRef<((confirmed: boolean) => void) | undefined>(undefined);
  const returnTo = useRef<HTMLButtonElement | null>(null);
  function restoreFocus(dialog: HTMLElement) {
    const button = returnTo.current;
    returnTo.current = null;
    if (
      button?.isConnected &&
      (document.activeElement === document.body || dialog.contains(document.activeElement))
    )
      button.focus();
  }
  function confirm(confirmed: boolean) {
    resolveConfirmation.current?.(confirmed);
    resolveConfirmation.current = undefined;
    setPrompt(undefined);
  }
  const [flight, setFlight] = useState<{ requestId: string; checking: boolean }>();
  const [notice, setNotice] = useState<{
    text: string;
    ok: boolean;
    target?: OperationResult;
    requestId?: string;
  }>();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      resolveConfirmation.current?.(false);
    };
  }, []);
  function forget(row: ControlReceipt) {
    store.write(row, true);
    completions.current.delete(row.requestId);
    setReceipts((all) => all.filter((item) => item.requestId !== row.requestId));
  }
  function run(
    row: ControlReceipt,
    request: (remember: () => void) => Promise<ControlOutcome | undefined>,
    checking = false,
  ) {
    const { requestId } = row;
    const publication = row.publication && publicationLabel(row.publication);
    const failure = (text: string) =>
      publication ? 'Публикация ' + publication + '. ' + text : text;
    let sent = checking;
    const remember = () => {
      sent = true;
      store.write(row, false);
      setReceipts((all) => [...all, row]);
    };
    if (lock.current) return;
    lock.current = true;
    setFlight({ requestId, checking });
    setNotice(undefined);
    request(remember)
      .then((value) => {
        if (!live.current || !value) return;
        const { result } = value;
        const unresolved = ['working', 'unknown', 'absent'].includes(result);
        const complete = completions.current.get(requestId);
        if (!unresolved) forget(row);
        const target = 'target' in value ? value.target : undefined;
        let text: string = labels[result];
        if (publication && !unresolved && result !== 'done')
          text =
            result === 'rejected' ? 'VK отклонил публикацию ' + publication + '.' : failure(text);
        if (result === 'unknown' && row.kind === 'poll')
          text = 'Результат неизвестен. Проверьте публикацию в VK.';
        if (result === 'done') {
          const edited = complete?.() === 'edited';
          const kind = target?.kind ?? row.kind;
          if (kind) text = savedLabels[kind] ?? labels.done;
          if (publication) text = 'Публикация ' + publication + ' подтверждена.';
          if (edited && row.kind)
            text = (previousEdit[row.kind] ?? text) + ' Новые правки не отправлены.';
        }
        setNotice({ requestId, text, ok: result === 'done', ...(target && { target }) });
        if (
          !unresolved &&
          [
            'done',
            'conflict',
            'finished',
            'manual',
            'banFailed',
            'banUnknown',
            'sending',
            'deliveryUnknown',
          ].includes(result)
        )
          refresh();
      })
      .catch((error: unknown) => {
        if (!live.current) return;
        if (
          error instanceof CabinetError &&
          ['forbidden', 'sign_in_required', 'stale_request'].includes(error.reason)
        ) {
          denied(error);
          return;
        }
        if (
          error instanceof CabinetError &&
          !checking &&
          ['not_sent', 'invalid_request'].includes(error.reason)
        ) {
          forget(row);
          setNotice({
            text: failure('Команда не отправлена. Обновите данные и повторите попытку.'),
            ok: false,
          });
          return;
        }
        setNotice({
          requestId,
          text: sent
            ? 'Не удалось получить ответ. Проверьте результат перед повтором.'
            : failure('Не удалось подготовить действие. Повторите попытку.'),
          ok: false,
        });
      })
      .finally(() => {
        lock.current = false;
        if (live.current) setFlight(undefined);
      })
      .catch(() => setFlight(undefined));
  }
  function save(expected: string, target = chat): Save {
    return (action, confirmation, original = expected, success, form) => {
      if (lock.current || !target) return;
      const { chatId, generation } = target;
      const object = subject(action, form);
      const previous = receipts.find((r) => matches(r, target, object));
      if (previous) {
        setNotice({
          ok: false,
          requestId: previous.requestId,
          text:
            action.kind === 'reminder'
              ? 'Сначала сверьте предыдущее назначение.'
              : 'Сначала сверьте результат предыдущего действия.',
        });
        return;
      }
      const requestId = crypto.randomUUID();
      const publication = action.kind === 'poll' ? store.nextPublication() : undefined;
      run(
        {
          chatId,
          generation,
          requestId,
          kind: action.kind,
          subject: object,
          ...(publication && { publication }),
        },
        async (remember) => {
          const cmd = { chatId, generation, requestId, expected: original, action };
          let ticket: string | null = null;
          if (confirmation) {
            // Во время подготовки fieldset отключён, и к открытию окна фокус уже потерян.
            const trigger = document.activeElement;
            const result = await client.detail({
              ...cmd,
              operation: view === 'owner' ? 'owner_prepare' : 'local_prepare',
              ticket: null,
              withResult: true,
            });
            if (result.result !== 'prepared' || !result.proof) return result;
            if (!live.current) return;
            const answer = await new Promise<boolean>((resolve) => {
              resolveConfirmation.current = resolve;
              if (typeof confirmation === 'string') {
                setDecision(decisions[action.kind] ?? 'Подтвердить');
                setPrompt(
                  publication
                    ? 'Публикация ' + publicationLabel(publication) + '\n' + confirmation
                    : confirmation,
                );
              } else {
                setDecision(confirmation.decision);
                setPrompt(confirmation.text);
              }
            });
            if (!live.current) return;
            if (!answer) {
              if (trigger instanceof HTMLButtonElement) returnTo.current = trigger;
              return;
            }
            ticket = result.proof;
          }
          if (success) completions.current.set(requestId, success);
          remember();
          return client.detail({
            ...cmd,
            operation: view === 'owner' ? 'owner_change' : 'local_change',
            ticket,
            withResult: true,
          });
        },
      );
    };
  }
  function check(row: ControlReceipt) {
    if (!receipts.includes(row)) return;
    const { chatId, generation, requestId } = row;
    run(
      row,
      () =>
        client.detail({
          operation: view === 'owner' ? 'owner_receipt' : 'local_receipt',
          chatId,
          generation,
          requestId,
          withResult: true,
        }),
      true,
    );
  }
  return {
    prompt,
    decision,
    confirm,
    restoreFocus,
    save,
    busy: flight !== undefined,
    sending: flight?.requestId,
    checking: flight?.checking,
    notice,
    receipts,
    check,
    dismiss: () => setNotice(undefined),
  };
}
