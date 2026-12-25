import type { createQuestionnaireCommands } from './questionnaire-commands';
import type { createLifecycleService } from '../core/lifecycle/service';
import { localMinute } from '../core/chat-control/local-minute';
import { parseBirthday } from '../core/birthdays/sources';
import { birthdaySources } from '../storage/birthday-sources';
import { participantAnswer } from './participant-answers';
import { selectParticipant } from './participant-selection';
import { birthdayCalendar, calendarActions, publicNames } from './birthday-calendar';
import { StorageError } from '../storage/errors';
import type { ConnectionScope, UserId } from '../contracts/index';
import { isVkUserId } from '../contracts/vk-user';
import { unquotedOriginalParts } from '../core/author-text';
import type { LlmClient } from '../llm/types';
import type { QueueHandlerInput, QueueCompletion } from '../core/chat-queue/types';
import type { LlmAdmission } from '../core/llm-admission';
import type { createAuthorizationService } from '../core/authorization/service';
import { createJobModelAttempts } from '../core/chat-queue/delegated-attempts';
import { formatChatControl } from '../core/chat-control/service';
import {
  commandRequest,
  commandChoice,
  unambiguousAdminRequest,
  passedCommandChoice,
  questionnaireChoice,
  retryQuestionnaireChoice,
  readQuietInterval,
} from '../core/agent-loop/command-choice';
import { estimateRequestInput } from '../core/context/budget';
import { createAttemptSummary } from '../core/agent-loop/summary';
import { chatControlStore } from '../storage/chat-control-store';
import { participantRegistryStore } from '../storage/participant-registry';
import type { Storage } from '../storage/types';
import { commandCatalog } from './command-catalog';
import { commandHelp } from './command-help';
import { commandRequestStore } from '../storage/command-request-store';
import { questionnaireManagementStore } from '../storage/questionnaire-management-store';
import { questionnaireCorrection } from '../core/questionnaire/correction';
import { withVkCommandDelivery } from '../channels/vk/command-delivery';
import { vkLocalId } from '../channels/vk/outbound';
import type { createVkChannel } from '../channels/vk/channel';
import type { CommandProposal } from '../contracts/command-action';

function adminTarget(
  command: CommandProposal,
  parts: readonly string[],
  mention: (text: string) => UserId | null,
) {
  const requests = parts.filter((part) => /[\p{L}\d]/u.test(part));
  if (requests.length !== 1) return;
  let target: UserId | undefined;
  const words: string[] = [];
  // Подпись ссылки остаётся внутри одного токена, даже если в ней есть пробелы.
  const body = requests[0]!.trim().replace(/[.!]+$/u, '');
  for (const [token] of body.matchAll(/\[[^[\]\r\n]+\]|[^\s,[\]]+|[[\]]/gu)) {
    const id = isVkUserId(token) ? token : mention(token);
    if (!id) words.push(token);
    else if (target) return;
    else target = id;
  }
  if (!unambiguousAdminRequest(command.action, words.join(' '))) return;
  const proposed = command.argument;
  if (proposed && (!target || (isVkUserId(proposed) ? proposed : mention(proposed)) !== target))
    return;
  return { target };
}

export function commandRequests(options: {
  storage: Storage;
  channel: ReturnType<typeof createVkChannel>;
  groupId: number;
  dispatch: (input: import('./command-dispatch').CommandDispatch) => Promise<boolean>;
  observing: () => boolean;
  submit: (work: QueueHandlerInput) => Promise<QueueCompletion | null>;
  questionnaires: ReturnType<typeof createQuestionnaireCommands>;
  lifecycle: Pick<
    ReturnType<typeof createLifecycleService>,
    'admissionScope' | 'isAdmissionCurrent'
  >;
  authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  client: LlmClient;
  sessionId: (scope: ConnectionScope) => string;
  admission: LlmAdmission;
  modelContextTokens: number;
}) {
  const { storage, authorization } = options;
  const controls = chatControlStore(storage);
  const requests = commandRequestStore(storage);
  const members = participantRegistryStore(storage);
  return async (work: QueueHandlerInput): Promise<QueueCompletion | null> => {
    const { scope, route, messageId } = work;
    if (
      !route ||
      route.kind === 'initiative' ||
      route.voiceCommand ||
      work.longTurn !== undefined ||
      work.followupQuestionId ||
      work.authorCheck ||
      work.authorReserve
    )
      return null;
    const source = await storage.contextMessages.get(scope, messageId);
    if (
      !source ||
      source.role !== 'user' ||
      source.forwardedIds?.length ||
      source.senderBot !== false ||
      source.forwardedSources?.length
    )
      return null;
    const text = (work.voiceTranscript ?? source.text).trim();
    if (
      !text ||
      text.startsWith('/') ||
      text.length > 3000 ||
      /(?:^|\s)[0-9a-f]{12,}(?:\s|$)/iu.test(text)
    )
      return null;
    const visible = () =>
      controls.read(scope).enabled &&
      controls.read(scope).mode === route.mode &&
      members.sourcesVisible(scope, [messageId]);
    const current = () => !work.signal.aborted && work.isCurrent() && visible();
    if (!current()) return { outcome: 'interrupted' };
    const actor = authorization.context({ scope, userId: source.userId });
    const role = await authorization.role(actor);
    if (!role.allowed || !current()) return null;
    const available = commandCatalog(role.value, route.isGroupChat);
    const pending = source.replyToMessageId
      ? requests.pending(scope, source.userId, source.replyToMessageId, Date.now())
      : undefined;
    const wanted = pending?.action.startsWith('parameter.')
      ? available.find((entry) => entry.action === pending.action.slice(10))
      : undefined;
    const quietInterval = (value: string) =>
      readQuietInterval(value, controls.read(scope).quietHours?.end);
    const param =
      wanted &&
      work.voiceTranscript === undefined &&
      ((wanted.argument === 'number' && /^[1-9]\d{0,8}$/u.test(text)) ||
        (wanted.argument === 'time' && localMinute(text) !== undefined) ||
        (wanted.argument === 'interval' && quietInterval(text)) ||
        (wanted.argument === 'date' && parseBirthday(text)) ||
        (wanted.argument === 'person' && isVkUserId(text)))
        ? { action: wanted.action, argument: text }
        : undefined;
    const confirmed =
      pending &&
      work.voiceTranscript === undefined &&
      /^(?:подтверждаю|подтвердить)[.!]?$/iu.test(text) &&
      available.some((item) => item.action === pending.action && item.textOnly);
    const correction = pending?.action === 'formCorrection' && work.voiceTranscript === undefined;
    const editing =
      route.isGroupChat &&
      !source.attachmentCount &&
      work.voiceTranscript === undefined &&
      questionnaireCorrection(text, !!source.replyToMessageId);
    const management = questionnaireManagementStore(storage);
    const version = correction
      ? pending.argument
      : editing
        ? management.version(scope, source.userId)
        : undefined;
    const resumed: CommandProposal | undefined = correction
      ? { action: 'formEdit' }
      : (param ??
        (confirmed && pending
          ? { action: pending.action, ...(pending.argument && { argument: pending.argument }) }
          : pending?.action === 'helpChoose' &&
              /^(?:профиль|анкета|напоминания|управление|расход|контексты)$/iu.test(text)
            ? { action: 'help', argument: text.toLowerCase() }
            : undefined));
    const cancel = pending && /^(?:отмена|нет|отменить|не надо)[.!]?$/iu.test(text);
    const aboutForm = route.isGroupChat && questionnaireChoice(text);
    let interruptedChoice = false;
    const select = async () => {
      const request = commandRequest(text, available, options.sessionId(scope), work.signal);
      const attempts = createJobModelAttempts(work, current, options.admission, undefined, true);
      const askModel = (input: typeof request) => {
        if (
          !current() ||
          estimateRequestInput(input) + input.maxOutputTokens > options.modelContextTokens
        )
          return;
        return attempts.helper(
          options.client,
          input,
          [messageId],
          0,
          current,
          { executor: 'main', step: 0 },
          undefined,
          'mode',
        );
      };
      let outcome = await askModel(request);
      const retry = aboutForm && retryQuestionnaireChoice(request, outcome);
      if (retry) outcome = await askModel(retry);
      if (outcome?.kind !== 'complete') {
        interruptedChoice = aboutForm;
        return null;
      }
      const proposal = commandChoice(outcome.text, text, available);
      interruptedChoice = aboutForm && !proposal && !passedCommandChoice(outcome.text);
      return proposal;
    };
    const author = unquotedOriginalParts(text);
    const mentions = [...new Set(author.flatMap((part) => options.channel.mentionedPeople(part)))];
    const selectedReply = pending?.action === 'questionnaireView' && mentions.length === 1;
    const command: CommandProposal | null | undefined = cancel
      ? { action: 'cancel' }
      : selectedReply
        ? { action: 'questionnaireView' }
        : (resumed ?? (await select()));
    if (!current()) return { outcome: 'interrupted' };
    if (!command && !interruptedChoice) return null;
    const allowed = async () => {
      const now = await authorization.role(actor);
      return (
        now.allowed &&
        now.value === role.value &&
        (await authorization.check(actor, 'commands.read')).allowed &&
        visible()
      );
    };
    if (!(await allowed())) return { outcome: 'interrupted' };
    function reply(body: string): QueueCompletion {
      return {
        outcome: 'completed',
        toolResultsCurrent: visible,
        verifyToolSources: allowed,
        toolSourceIds: [messageId],
        result: { kind: 'complete', text: body, summary: createAttemptSummary().snapshot(0) },
      };
    }
    if (!command)
      return reply('Не удалось разобрать просьбу. Пожалуйста, уточни, что сделать с анкетой.');
    const user = source.userId;
    const sender = vkLocalId(user);
    const ask = async (
      prompt: string,
      action: string,
      argument?: string,
    ): Promise<QueueCompletion> => {
      if (!sender || !current() || !requests.open(scope, messageId, user, action, argument))
        return { outcome: 'interrupted' };
      const receipt = await withVkCommandDelivery(
        options.groupId,
        sender,
        Number(source.messageId),
        () =>
          options.channel.deliverQuestionnairePart(scope, prompt, {
            ...(route.isGroupChat && { replyToMessageId: source.messageId, replyAuthor: user }),
            signal: work.signal,
            isCurrent: current,
            allow: allowed,
          }),
      );
      if (receipt.kind === 'delivered' && current())
        requests.delivered(scope, messageId, receipt.receipt.messageId, Date.now());
      return { outcome: receipt.kind === 'delivered' ? 'completed' : 'failed' };
    };
    if (pending && (cancel || (resumed && !confirmed && !correction))) {
      if (!requests.complete(scope, pending, user, Date.now(), () => true))
        return { outcome: 'interrupted' };
      if (cancel) return reply('Отменил просьбу.');
    }
    if (command.action === 'formEdit' && (editing || correction)) {
      if (
        !route.isGroupChat ||
        mentions.length ||
        source.attachmentCount ||
        !(await authorization.check(actor, 'onboarding.self.manage', user)).allowed ||
        !current()
      )
        return { outcome: 'interrupted' };
      if (!version) return reply('Не нашёл доступную анкету для правки.');
      const change = () =>
        management.correct(
          scope,
          user,
          messageId,
          version,
          correction ? pending.source : messageId,
        );
      let result;
      try {
        result = correction
          ? requests.complete(scope, pending, user, Date.now(), change)
          : change();
      } catch (error) {
        if (!(error instanceof StorageError)) throw error;
        if (!management.corrected(scope, user, messageId))
          return reply('Не удалось подтвердить изменение. Проверьте анкету.');
        result = 'saved';
      }
      if (result === 'saved')
        return {
          ...reply('Ответ в анкете исправлен.'),
          toolResultsCurrent: () => visible() && management.corrected(scope, user, messageId),
        };
      if (result === 'changed' || !result)
        return reply('Анкета изменилась. Повторите просьбу с новым значением.');
      if (result === 'value' && !correction)
        return ask(
          'Что записать в это поле? Ответьте новым значением или напишите «Отмена».',
          'formCorrection',
          version,
        );
      if (result === 'position' && !correction)
        return ask(
          'Есть несколько подходящих вопросов. Ответьте номером нужного вопроса или напишите «Отмена».',
          'formCorrection',
          version,
        );
      if (result === 'interest' && !correction)
        return ask(
          'В анкете несколько интересов. Ответьте прежним названием нужного интереса или напишите «Отмена».',
          'formCorrection',
          version,
        );
      return reply(
        'Уточните поле и новое значение. Например, «Пенёк, измени в моей анкете город на Казань».',
      );
    }
    if (command.action === 'questionnaireSelf' || command.action === 'questionnaireView') {
      const personal = command.action === 'questionnaireSelf';
      let group = scope;
      if (!route.isGroupChat) {
        const target =
          author.map((part) => part.match(/(?:^|\s)(vk:2\d{9})(?=\s|$)/u)?.[1]).find(Boolean) ??
          (selectedReply ? pending?.argument : null);
        if (!target || !/^vk:2\d{9}$/u.test(target))
          return reply('Укажите беседу для просмотра анкеты, например vk:2000000001.');
        try {
          group = options.lifecycle.admissionScope(target as ConnectionScope['chatId']);
        } catch (error) {
          if (error instanceof StorageError) return reply('Беседа недоступна.');
          throw error;
        }
      }
      const parent =
        source.replyToMessageId && route.isGroupChat
          ? await storage.contextMessages.reply(scope, source.replyToMessageId, messageId, 64)
          : undefined;
      const byReply =
        parent?.role === 'user' && parent.senderBot === false ? parent.userId : undefined;
      const explicit = mentions[0] ?? byReply;
      const resolve = () => {
        if (personal) return user;
        if (mentions.length > 1 || (byReply && mentions.length && mentions[0] !== byReply)) return;
        const snapshot = publicNames(storage, group);
        const rows = snapshot.rows;
        const name =
          command.argument && options.channel.questionnaireMention(command.argument)
            ? undefined
            : command.argument;
        return selectParticipant(rows, snapshot.complete, name, explicit);
      };
      const subject = resolve();
      if (!subject)
        return ask(
          'Чью анкету показать? Ответьте на это сообщение упоминанием участника.',
          command.action,
          group.chatId,
        );
      if (
        selectedReply &&
        pending &&
        !requests.complete(scope, pending, user, Date.now(), () => true)
      )
        return { outcome: 'interrupted' };
      const valid = () => current() && subject === resolve();
      const mayView = async () =>
        valid() &&
        (await authorization.check(actor, 'onboarding.self.manage', user)).allowed &&
        (await allowed()) &&
        valid();
      if (!sender || !(await mayView())) return { outcome: 'interrupted' };
      await withVkCommandDelivery(options.groupId, sender, Number(source.messageId), () =>
        options.questionnaires.showSelected(scope, user, group, subject, source.messageId, {
          signal: work.signal,
          isCurrent: valid,
          allow: mayView,
        }),
      );
      return { outcome: 'completed' };
    }
    if (route.isGroupChat && calendarActions.has(command.action)) {
      const calendar = birthdayCalendar(storage, scope, options.channel.birthdays);
      const read = (signal: AbortSignal) =>
        calendar.answer(signal, Date.now(), command.action, user, command.argument, mentions);
      const data = await read(work.signal);
      const fresh = () => visible() && calendar.current(data.signature, Date.now());
      if (!current() || !fresh()) return { outcome: 'interrupted' };
      // Шлюз запрашивает допуск повторно из очереди VK. Не ставим чтение в ту же занятую очередь.
      let checkedUntil = 0;
      return {
        ...reply(data.text),
        toolResultsCurrent: fresh,
        verifyToolSources: async () => {
          if (!(await allowed()) || !fresh()) return false;
          if (Date.now() >= checkedUntil) {
            if ((await read(AbortSignal.timeout(12_000))).text !== data.text) return false;
            checkedUntil = Date.now() + 5000;
          }
          return fresh();
        },
      };
    }
    if (route.isGroupChat) {
      const read = () =>
        participantAnswer(storage, scope, command.action, command.argument, mentions);
      const data = read();
      if (data)
        return {
          ...reply(data.text),
          toolResultsCurrent: () => visible() && read()?.signature === data.signature,
        };
    }
    const operation = available.find((item) => item.action === command.action);
    if (!operation) return null;
    const prompts = {
      time: 'В какое время? Например, 09:00.',
      interval: 'Какие тихие часы установить? Например, с 23 до 8.',
      date: 'Укажите день и месяц своего рождения, например 12 мая. Дата будет видна в этой беседе, если вы её не скрывали.',
      number: 'Укажите номер цифрами.',
      person: 'Укажите одного участника, например vk:42.',
    };
    const type = operation.argument;
    let person: UserId | undefined;
    if (type === 'person' && operation.syntax) {
      if (param || confirmed) {
        if (!isVkUserId(command.argument))
          return ask(prompts.person, 'parameter.' + operation.action);
        person = command.argument;
      } else {
        const request = adminTarget(command, author, options.channel.questionnaireMention);
        if (!request || (request.target && source.replyToMessageId))
          return ask(prompts.person, 'parameter.' + operation.action);
        person = request.target;
      }
    }
    if (
      type &&
      type !== 'topic' &&
      type !== 'text' &&
      ((!command.argument && !(type === 'person' && (person || source.replyToMessageId))) ||
        (type === 'date' && !parseBirthday(command.argument ?? '')) ||
        (type === 'time' && localMinute(command.argument ?? '') === undefined) ||
        (type === 'interval' && !quietInterval(command.argument ?? '')))
    ) {
      return ask(
        operation.description + '. ' + prompts[type] + ' Ответьте текстом или напишите «Отмена».',
        'parameter.' + operation.action,
      );
    }
    if (operation.textOnly && work.voiceTranscript !== undefined && command.action !== 'quietSet') {
      if (
        command.action === 'formSave' ||
        command.action === 'pictureAttach' ||
        command.action === 'pictureNumber'
      )
        return reply(
          'Нужен текстовый ответ на исходное сообщение с анкетой или картинкой. Укажите, что именно сохранить.',
        );
      return ask(
        operation.description +
          (person || command.argument ? ' — ' + (person ?? command.argument) : '') +
          (route.isGroupChat ? ' в этой беседе' : ' в личке') +
          '? Ответьте текстом «Подтверждаю» или «Отмена».',
        operation.action,
        person ?? command.argument,
      );
    }
    if (operation.action.startsWith('birthday') && route.isGroupChat) {
      if (!(await authorization.check(actor, 'profile.self.manage', user)).allowed || !current())
        return { outcome: 'interrupted' };
      const change = () =>
        birthdaySources(storage).update(scope, user, messageId, operation.action, command.argument);
      const notice =
        confirmed && pending
          ? requests.complete(scope, pending, user, Date.now(), change)
          : change();
      return notice ? reply(notice) : { outcome: 'interrupted' };
    }
    if (operation.action === 'pictureAttach' && source.attachmentCount) {
      // Явная просьба с собственным вложением обрабатывается на входе. Одного вывода модели для замены недостаточно.
      return reply(
        'Чтобы заменить фото, отправьте одну свою фотографию с просьбой «Пенёк, добавь фото в мою анкету».',
      );
    }
    if (operation.action === 'formSave') {
      if (
        !source.replyToMessageId ||
        source.attachmentCount ||
        !route.isGroupChat ||
        source.senderBot !== false
      )
        return reply('Ответьте на оригинал готовой анкеты и попросите сохранить её.');
      if (!(await authorization.check(actor, 'onboarding.self.manage', user)).allowed || !current())
        return { outcome: 'interrupted' };
      if (!requests.open(scope, messageId, user, operation.action))
        return { outcome: 'interrupted' };
      return (await options.submit(work)) ?? { outcome: 'interrupted' };
    }
    if (operation.syntax) {
      let syntax = operation.syntax;
      if (operation.argument) {
        const argument = command.argument;
        if (operation.argument === 'person') {
          if (person) syntax += ' ' + person;
          else if (argument || !source.replyToMessageId)
            return ask(
              'Укажите одного участника для действия «' +
                operation.description +
                '», например vk:42.',
              'parameter.' + operation.action,
            );
        } else {
          if (!argument || (operation.argument === 'number' && !/^[1-9]\d*$/u.test(argument)))
            return reply('Уточните параметр для действия «' + operation.description + '».');
          syntax += ' ' + argument;
        }
      }
      if (confirmed && pending && !requests.complete(scope, pending, user, Date.now(), () => true))
        return { outcome: 'interrupted' };
      const parent =
        source.replyToMessageId && !confirmed && !param
          ? await storage.contextMessages.reply(scope, source.replyToMessageId, messageId, 64)
          : null;
      if (!requests.open(scope, messageId, user, operation.action))
        return { outcome: 'interrupted' };
      const sent = await options.dispatch({
        scope,
        actor,
        source,
        group: route.isGroupChat,
        ...(confirmed && pending && { confirmedSource: pending.source }),
        syntax,
        current: () =>
          !work.signal.aborted && work.isCurrent() && members.sourcesVisible(scope, [messageId]),
        ...(operation.action === 'modeSilent' && {
          observing: () =>
            options.observing() &&
            options.lifecycle.isAdmissionCurrent(scope) &&
            members.sourcesVisible(scope, [messageId]),
        }),
        // Изменение назначения завершает прежнюю ревизию. Обработчик проверяет
        // поколение и новую ревизию перед публикацией результата.
        ...((operation.action === 'grant' || operation.action === 'remove') && {
          observing: options.observing,
        }),
        ...(parent && { parent }),
      });
      return sent
        ? { outcome: 'completed' }
        : reply('Для этого действия не хватает прав или исходных данных.');
    }
    if (command.action === 'quietSet') {
      const hours = quietInterval(command.argument ?? '');
      if (!hours) return reply('Уточните начало и конец тихих часов, например с 23 до 8.');
      if (work.voiceTranscript !== undefined) {
        const time = (minutes: number) =>
          String(Math.floor(minutes / 60)).padStart(2, '0') +
          ':' +
          String(minutes % 60).padStart(2, '0');
        const interval = time(hours.start) + '–' + time(hours.end);
        return ask(
          'Установить тихие часы этой беседы на ' +
            interval +
            '? Ответьте текстом «Подтверждаю» или «Отмена».',
          command.action,
          interval,
        );
      }
      const result = await authorization.controlChat(
        actor,
        { kind: 'quietHours', hours },
        current,
        {
          sourceChatId: scope.chatId,
          messageId: Number(source.messageId),
          timestamp: source.timestamp,
        },
        () => {
          if (
            confirmed &&
            pending &&
            !requests.complete(scope, pending, user, Date.now(), () => true)
          )
            throw Error('expired_confirmation');
        },
      );
      if (!result.allowed || result.value.status === 'duplicate') return { outcome: 'interrupted' };
      return reply(
        formatChatControl(scope, { kind: 'quietHours', hours }, result.value, Date.now()) ??
          'Тихие часы сохранены.',
      );
    }
    if (command.action === 'helpChoose')
      return ask(
        'Какой раздел открыть? Ответьте на это сообщение названием раздела — анкета, профиль или напоминания.',
        command.action,
      );
    if (command.action === 'help') {
      return reply(
        commandHelp(
          role.value,
          route.isGroupChat ? scope : undefined,
          true,
          route.mode,
          source.userId,
          command.argument ? '/помощь ' + command.argument : '/помощь',
        ),
      );
    }
    return null;
  };
}
