import type { BotRole, ConnectionScope, IncomingMessage } from '../contracts/index';
import { vkMentionCommand } from '../channels/vk/normalize';
import { topicForgetIntent } from '../core/context/topic-forget-intent';
import { sayWords } from '../core/message-router/voice-intent';
import {
  privateQuestionnaireHint,
  ownQuestionnaireView,
  otherQuestionnaireView,
  privateQuestionnaireViewHint,
  saveSubmittedQuestionnaire,
} from '../core/questionnaire/text';
import { usageCommandText } from './token-budget';

export const helpAction = {
  action: 'commands.read',
  minimumRole: 'member',
  journalLabel: 'Подсказка по командам',
} as const;

const helpRequest = /^\/(?:помощь|команды)(?:\s+([\s\S]+))?$/iu;

export function isCommandHelp(text: string) {
  return helpRequest.test(text.trim());
}

export function commandHelp(
  role: BotRole,
  groupScope: ConnectionScope | undefined,
  enabled: boolean,
  mode: 'normal' | 'active' | 'silent',
  actor: string,
  request = '/помощь',
  forModel = false,
  localCabinet?: string,
  assistantSelected = false,
) {
  const group = groupScope !== undefined;
  const ordinary = enabled && mode !== 'silent';
  const manage = enabled && groupScope !== undefined && role !== 'member';
  const topic = helpRequest.exec(request.trim())?.[1]?.toLowerCase();
  const usage = !group && role === 'owner';
  const topics: string[] = [];
  if (!topic && ordinary) topics.push('Просите словами или голосом. Подтверждайте текстом.');
  if (!topic && ordinary && group)
    topics.push('«Пенёк, покажи анкету Иры» · «У кого ближайшие дни рождения?»');
  if (!topic && manage) topics.push('/поздравления — проверить расписание.');
  if (ordinary && !group) {
    const prefix = assistantSelected ? 'Пенёк, ' : '';
    if (topic === 'контексты' || topic === 'контекст')
      return [
        'Личные разговоры с Пеньком',
        prefix + '/новый-контекст Отпуск — начать пустой разговор. Название можно пропустить.',
        prefix + '/контексты — список с датами. Для второй страницы добавь 2.',
        prefix +
          '/контекст 2 — открыть разговор. Можно также ответить на сообщение или файл из него.',
        prefix + '/сжать — сохранить краткую сводку, оставив переписку.',
        prefix + '/удалить-контекст 2 — проверить состав удаления и получить код на пять минут.',
        prefix +
          '/подтвердить-удаление-контекста <код> — удалить разговор и отменить его напоминания.',
      ].join('\n');
    topics.push(prefix + '/помощь контексты — создать, открыть, сжать или удалить разговор.');
  }
  if (localCabinet) {
    const line = 'Кабинет этой беседы — ' + localCabinet;
    if (topic === 'кабинет' || topic === 'аналитика') return line;
    topics.push(line);
  }
  if (ordinary || manage) {
    const actions = [ordinary && 'заполнение и просмотр', manage && 'вопросы беседы'].filter(
      Boolean,
    );
    topics.push('/помощь анкета — ' + actions.join(', ') + '.');
  }
  if (ordinary)
    topics.push(
      '/помощь профиль — посмотреть и исправить свои факты.',
      '/помощь напоминания — создать, посмотреть или отменить.',
      ...(!group ? ['/забудь тему «название» — подтвердить удаление одной темы.'] : []),
      'Попроси нарисовать картинку или напиши /нарисуй описание. Для правки приложи одно фото или ответь на него. Создание и правка платные.',
      '/презентация 2 тема — разрешить до двух платных рисунков для презентации.',
      '/исследуй тема — подтвердить платное исследование по этой теме.',
      '/скажи Доброе утро — прочитать эти слова вслух.',
      '/скажи в ответ на сообщение — прочитать выбранную реплику.',
    );
  if (manage) topics.push('/помощь управление — продлить паузу или узнать, почему бот ответил.');
  if (topic === 'анкета' && (ordinary || manage)) {
    const lines = ['Анкета'];
    if (ordinary && group) {
      lines.push(
        '/анкета — начать или продолжить заполнение.',
        `Чтобы записать анкету в профиль автора, нажмите «Ответить» на исходном тексте или фото в беседе и попросите «${saveSubmittedQuestionnaire}».`,
        `${ownQuestionnaireView} — посмотреть свою анкету.`,
        '/анкета пауза · /анкета отмена — приостановить или отменить заполнение.',
        '/анкета вопросы — посмотреть действующий список вопросов.',
        forModel
          ? `${otherQuestionnaireView} — посмотреть доступные ответы другого участника по упоминанию.`
          : `${ownQuestionnaireView} @id${actor.slice(3)} — пример просмотра по упоминанию.`,
        '/анкета фото — приложите одну свою фотографию, чтобы сразу добавить или заменить её. Для выбора рисунка Пенька ответьте на него командой и подтвердите выбор. В подборке укажите номер.',
        '/анкета фото снять — убрать картинку, сохранив ответы.',
        '/анкета изменить — исправить свой ответ.',
        '/анкета удалить — удалить свою анкету с подтверждением.',
      );
    }
    if (ordinary && !group) lines.push(privateQuestionnaireHint, privateQuestionnaireViewHint);
    if (manage)
      lines.push(
        '/анкета вопросы изменить — открыть редактор.',
        '/вопросы · /вопросы изменить — прежние команды просмотра и правки.',
      );
    return lines.join('\n');
  }
  if (topic === 'профиль' && ordinary)
    return [
      'Профиль',
      ...(group
        ? [
            'Учитываю открытые даты из VK, профилей, анкет и ваших сообщений. «Мой день рождения 12 мая» уточняет дату. «Скрой мой день рождения» скроет её, «Не поздравляй меня» отменит только поздравления.',
          ]
        : []),
      group
        ? '/профиль — получить в личке список своих фактов из этой беседы.'
        : '/профиль — открыть профиль этого личного диалога. Для выбора беседы укажите её ID, например /профиль vk:2000000001.',
      '/называй меня <форма> — задать обращение в этом чате.',
      '/обращайся ко мне как в VK — вернуть имя VK.',
      ...(group
        ? [
            '/скрой моё обращение — не показывать его в беседе.',
            '/показывай моё обращение в беседе — разрешить его показывать.',
          ]
        : []),
      'Чтобы исправить факт, ответьте на ту часть личного списка, где он указан. Подставьте номер факта и новое значение, например /исправить 2 Казань.',
    ].join('\n');
  if (topic === 'напоминания' && ordinary) {
    return [
      'Личные напоминания',
      (group ? 'Пенёк, /напомни' : '/Напомни') + ' мне через 20 минут взять документы',
      'Напоминание придёт в личку.',
      'В личке /Мои напоминания — посмотреть список.',
      'Если подтверждение пропало, откройте список и скопируйте предложенную команду проверки или повтора.',
      '/Уточни напоминание #12 в 18:00 — дополнить задание.',
      '/Проверь напоминание #12 — узнать статус.',
      '/Повтори подтверждение #12 — запросить повтор.',
      ...(group
        ? [
            '/Отмени напоминание здесь #12 — отменить своё личное напоминание, которое доставляется в беседу.',
          ]
        : []),
      ...(group && manage
        ? [
            '/напомни всем в 18:00 про встречу — общее напоминание.',
            '/Уточни общее напоминание #12 в 18:00 — уточнить заказ.',
          ]
        : []),
      '/Создать ещё одно #12 — пример команды для копии на тот же срок в личке.',
      'В личке /Отмени напоминание — выбрать задание. /Отмени напоминание 12 — пример отмены по номеру.',
      'В личке: /пояс-напоминаний Europe/Moscow — выбрать часовой пояс.',
    ].join('\n');
  }
  if (topic === 'управление' && manage)
    return [
      'Управление',
      '/поздравления включить · /поздравления время 09:00 · /поздравления выключить. Изначально выключены, время по умолчанию 10:00 по часовому поясу беседы.',
      'Чтобы продлить действующую паузу самостоятельных реплик на пять минут, отправьте команду в беседу.',
      '/продлить-паузу 5',
      '',
      'Чтобы узнать, почему бот ответил в этой беседе, скопируйте следующую строку в личку сообщества.',
      forModel
        ? '/почему ты так ответил <ID беседы>@<поколение>'
        : `/почему ты так ответил ${groupScope.chatId}@${groupScope.generation}`,
    ].join('\n');
  const usageLine = usageCommandText + ' — расход по беседам.';
  if (topic === 'расход' && usage) return usageLine;
  if (topic)
    return topics.length
      ? ['Доступные темы', ...topics].join('\n')
      : 'Открыть доступные команды — /помощь.';
  const lines = ['Доступные команды', ...topics];
  if (ordinary) {
    lines.push(
      '/профиль — свои факты. /мои-данные — выгрузка.',
      '/отключить-профиль · /удалить-мои-данные · /статус-удаления',
    );
    if (group) lines.push('Пенёк, что было вчера? — пересказать переписку.');
    if (group && mode === 'active')
      lines.push('/помолчи — поставить самостоятельные реплики на паузу.');
  }
  if (ordinary || manage) lines.push('/персонаж — текущий персонаж и доступные имена.');
  if (group && (ordinary || manage))
    lines.push('/паспорт — сведения о беседе. /правила — правила.');
  if (manage)
    lines.push(
      '/настройки · /режим · /тихие-часы · /часовой-пояс',
      '/приветствие · /приглашение — посмотреть состояние и варианты.',
      '/назначить-админа · /снять-админа — ответом на сообщение человека или с VK ID, например /назначить-админа vk:42.',
    );
  if (usage) {
    const target = 'vk:2000000041@7 vk:42';
    lines.push(
      '/Приостановленные беседы — управление подключениями.',
      'Владелец может включить или выключить ранее подключённую беседу или личку. Примеры команд из лички владельца — /выключить-бота vk:2000000041@7 и /включить-бота vk:42@3.',
      '/беседы-без-админов — восстановление управления.',
      usageLine,
      'ID беседы и поколение показывает /настройки в беседе.',
      `/назначить-админа ${target}`,
      `/снять-админа ${target}`,
      `/отозвать-админа ${target} Причина отзыва`,
      `/аудит-админа ${target}`,
      `/отменить-отзыв ${target}`,
    );
  }
  return lines.join('\n');
}

const namedSlash = /^\s*пен[её]к\s*,\s*(\/[\s\S]*)$/iu;

export function commandInput(message: IncomingMessage, groupId: number): IncomingMessage {
  const literal = message.literalText ?? message.text;
  if (message.isBot === false && !message.hasForwarded && message.attachments.length === 0) {
    const candidates = [literal, namedSlash.exec(literal)?.[1], vkMentionCommand(literal, groupId)];
    const voiceCommand = candidates.find(
      (text) => text !== undefined && sayWords(text) !== undefined,
    );
    if (voiceCommand !== undefined) return { ...message, text: voiceCommand, literalText: literal };
  }
  if (
    !message.isGroupChat ||
    message.isBot !== false ||
    message.hasForwarded ||
    message.attachments.length ||
    message.replyAddress === 'other' ||
    message.replyAddress === 'unknown'
  )
    return message;
  const command =
    namedSlash.exec(literal)?.[1] ??
    (message.isMentioned
      ? (vkMentionCommand(literal, groupId) ?? namedSlash.exec(message.text)?.[1])
      : undefined);
  return command ? { ...message, text: command, literalText: literal } : message;
}

export function explicitOrder(text: string) {
  const candidate = namedSlash.exec(text)?.[1] ?? text.trim();
  const found = /^\/(нарисуй|презентация|исследуй)\s+([\s\S]+)$/iu.exec(candidate);
  const command = found?.[1]?.toLowerCase();
  const input = found?.[2]?.trim();
  if (!input || (command !== 'нарисуй' && command !== 'презентация' && command !== 'исследуй'))
    return;
  return { command, input } as const;
}

// У личного сообщения пересылка может не дойти до worker как отдельный
// источник. Проверяем исходный конверт до допуска платного заказа или удаления.
export function unsafeOrder(message: IncomingMessage, groupId: number) {
  if (!(
    message.hasForwarded ||
    message.hasOtherAddress ||
    message.replyAddress === 'other' ||
    message.replyAddress === 'unknown' ||
    message.unverifiedReplyToMessageId
  ))
    return false;
  const literal = message.literalText ?? message.text;
  const mentioned = message.isMentioned && vkMentionCommand(literal, groupId);
  if (
    mentioned &&
    explicitOrder(mentioned)?.command === 'презентация' &&
    message.replyAddress === 'other' &&
    !message.hasForwarded &&
    !message.hasOtherAddress &&
    !message.unverifiedReplyToMessageId
  )
    return false;
  const texts = [message.text, literal, vkMentionCommand(literal, groupId)];
  return texts.some(
    (text) =>
      !!text &&
      (!!explicitOrder(text) ||
        (!message.isGroupChat && topicForgetIntent(text).kind === 'request')),
  );
}

export function addressedSlash(message: IncomingMessage) {
  if (
    message.isBot !== false ||
    message.hasForwarded ||
    message.attachments.length ||
    message.replyAddress === 'other' ||
    message.replyAddress === 'unknown' ||
    message.hasOtherAddress
  )
    return false;
  const text = message.text.trim();
  if (!/^\/[\p{L}\p{N}_-]+(?:\s|$)/u.test(text)) return false;
  return (
    namedSlash.test(message.literalText ?? '') ||
    isCommandHelp(text) ||
    !message.isGroupChat ||
    message.isMentioned ||
    message.isReplyToBot ||
    /^\/анкета(?:\s|$)/iu.test(text)
  );
}

export function unknownHint(text: string, activeForm = false) {
  const management = /^\/анкета\s+(изменить|удалить)$/iu.exec(text.trim());
  if (management)
    return `Отправьте /анкета ${management[1]!.toLowerCase()} в беседе, где вы заполнили анкету.`;
  return activeForm || /^\/анкета(?:\s|$)/iu.test(text.trim())
    ? 'Неизвестная команда анкеты. Для паузы отправьте /анкета пауза, для отмены — /анкета отмена.'
    : 'Неизвестная команда. Список доступных команд — /помощь.';
}
