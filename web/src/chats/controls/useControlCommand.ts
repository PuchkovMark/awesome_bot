import { useEffect, useRef, useState } from 'react';
import type {
  ControlAction,
  ControlState,
  ControlOutcome,
  OperationResult,
} from '../../../../src/contracts/cabinet-controls';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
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
export type Save = (
  action: ControlAction,
  confirm?: string | { text: string; decision: string },
  expected?: string,
  success?: () => void,
) => void;
export type EditorProps = { data: ControlState; save: Save };
export function useControlCommand(
  view: 'owner' | 'local',
  chat: CabinetTarget | undefined,
  client: CabinetClient,
  refresh: () => void,
  denied: (e: CabinetError) => void,
) {
  const key =
    (view === 'owner' ? 'owner-control/' : 'control/') +
    (chat ? chat.chatId + '/' + chat.generation : 'mine');
  const currentTarget = useRef(chat);
  const [pending, setPending] = useState(() => {
    try {
      const saved = sessionStorage.getItem(key);
      if (!chat && saved) {
        const [id, chatId, generation] = saved.split('/');
        if (
          !id ||
          !chatId ||
          !/^vk:[1-9]\d+$/.test(chatId) ||
          !Number.isSafeInteger(Number(generation))
        )
          return null;
        currentTarget.current = {
          chatId: chatId as CabinetTarget['chatId'],
          generation: Number(generation),
        };
        return id;
      }
      return saved;
    } catch {
      return null;
    }
  });
  const submitted = useRef<
    { id: string; complete?: () => void; kind: ControlAction['kind'] } | undefined
  >(undefined);
  const lock = useRef(false);
  const [prompt, setPrompt] = useState<string>();
  const [decision, setDecision] = useState('Подтвердить');
  const resolveConfirmation = useRef<((confirmed: boolean) => void) | undefined>(undefined);
  function confirm(confirmed: boolean) {
    resolveConfirmation.current?.(confirmed);
    resolveConfirmation.current = undefined;
    setPrompt(undefined);
  }
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; ok: boolean; target?: OperationResult }>();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      resolveConfirmation.current?.(false);
    };
  }, []);
  function remember(id: string | null) {
    setPending(id);
    try {
      if (id)
        sessionStorage.setItem(
          key,
          chat
            ? id
            : [id, currentTarget.current?.chatId, currentTarget.current?.generation].join('/'),
        );
      else sessionStorage.removeItem(key);
    } catch {
      /* Сверка остаётся доступна в открытой вкладке. */
    }
  }
  function run(requestId: string, request: () => Promise<ControlOutcome | undefined>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice(undefined);
    request()
      .then((value) => {
        if (!live.current || !value) return;
        const { result } = value;
        const unresolved = ['working', 'unknown', 'absent'].includes(result);
        remember(unresolved ? requestId : null);
        const sent = submitted.current;
        if (!unresolved) submitted.current = undefined;
        const target = 'target' in value ? value.target : undefined;
        let text: string = labels[result];
        if (result === 'done') {
          if (sent?.id === requestId) sent.complete?.();
          const kind = target?.kind ?? sent?.kind;
          if (kind) text = savedLabels[kind] ?? labels.done;
        }
        setNotice({ text, ok: result === 'done', ...(target && { target }) });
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
          remember(null);
          denied(error);
          return;
        }
        if (
          error instanceof CabinetError &&
          ['not_sent', 'invalid_request'].includes(error.reason)
        ) {
          submitted.current = undefined;
          remember(null);
          setNotice({
            text: 'Команда не отправлена. Обновите данные и повторите попытку.',
            ok: false,
          });
          return;
        }
        setNotice({
          text:
            submitted.current?.id === requestId || pending
              ? 'Не удалось получить ответ. Проверьте результат перед повтором.'
              : 'Не удалось подготовить действие. Повторите попытку.',
          ok: false,
        });
      })
      .finally(() => {
        lock.current = false;
        if (live.current) setBusy(false);
      })
      .catch(() => setBusy(false));
  }
  function save(expected: string, target = chat): Save {
    return (action, confirmation, original = expected, success) => {
      if (pending || lock.current || !target) return;
      const { chatId, generation } = target;
      currentTarget.current = target;
      const requestId = crypto.randomUUID();
      run(requestId, async () => {
        const cmd = { chatId, generation, requestId, expected: original, action };
        let ticket: string | null = null;
        if (confirmation) {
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
              setPrompt(confirmation);
            } else {
              setDecision(confirmation.decision);
              setPrompt(confirmation.text);
            }
          });
          if (!answer || !live.current) return;
          ticket = result.proof;
        }
        submitted.current = {
          id: requestId,
          kind: action.kind,
          ...(success && { complete: success }),
        };
        remember(requestId);
        return client.detail({
          ...cmd,
          operation: view === 'owner' ? 'owner_change' : 'local_change',
          ticket,
          withResult: true,
        });
      });
    };
  }
  function check() {
    const target = currentTarget.current;
    if (!target) return;
    const { chatId, generation } = target;
    if (pending)
      run(pending, () =>
        client.detail({
          operation: view === 'owner' ? 'owner_receipt' : 'local_receipt',
          chatId,
          generation,
          requestId: pending,
          withResult: true,
        }),
      );
  }
  return {
    prompt,
    decision,
    confirm,
    save,
    busy,
    notice,
    pending,
    check,
    dismiss: () => setNotice(undefined),
  };
}
