import type { IncomingMessage } from '../../contracts/index';
import type { RoutingInput, RoutingDecision } from './types';
import {
  directlyAddressesName,
  leadingBotAddress,
  matchGroupBotName,
  ownNameText,
} from './name-address';
import { validIncoming } from './validation';
import { autonomousCause } from './autonomous-rules';
import { voiceAddressesName } from './voice-intent';

function unavailableAttachmentReply(message: IncomingMessage): boolean {
  return (
    message.replyAddress === 'unknown' &&
    (message.replyHasPhoto === true || message.replyHasDocument === true) &&
    !!message.unverifiedReplyToMessageId &&
    !message.hasOtherAddress &&
    !message.hasForwarded
  );
}

function attachmentReplyAddress(message: IncomingMessage): boolean {
  return (
    !!message.text.trim() &&
    !message.text.trimStart().startsWith('/') &&
    (unavailableAttachmentReply(message) ||
      (message.replyAddress === 'other' &&
        !!message.replyToMessageId &&
        !!message.replyAuthorId &&
        !message.hasOtherAddress &&
        !message.hasForwarded &&
        (message.replyHasVoice === true ||
          message.replyHasPhoto === true ||
          message.replyHasDocument === true ||
          message.attachments.some(({ kind }) => kind === 'photo' || kind === 'doc'))))
  );
}

function platformGroupRoute(message: IncomingMessage, photoName = false) {
  const address =
    message.replyAddress ??
    (message.isReplyToBot ? 'bot' : message.replyToMessageId !== undefined ? 'unknown' : undefined);
  if (address === 'unknown' && !unavailableAttachmentReply(message)) return 'reply_unknown';
  if (address === 'unknown' && message.soleBotMention !== true)
    return photoName ? null : 'reply_unknown';
  if (address === 'other' && (!message.isMentioned || message.soleBotMention !== true))
    return photoName ? null : 'reply_other';
  if (message.isMentioned) return 'mention';
  if (message.isReplyToBot) return 'reply';
  return null;
}

export function ordinaryGroupRoute(message: IncomingMessage, questionnaireName = false) {
  const platform = platformGroupRoute(
    message,
    attachmentReplyAddress(message) && directlyAddressesName(message.text),
  );
  if (platform) return platform;
  return questionnaireName ||
    (!message.hasForwarded && leadingBotAddress(message.text)) ||
    directlyAddressesName(message.text)
    ? 'name'
    : null;
}

export function routeMessage(input: RoutingInput): RoutingDecision {
  if (!input || typeof input !== 'object') return { kind: 'silence', reason: 'invalid_input' };
  const { message, settings, service } = input;
  const silent = (
    reason: Extract<RoutingDecision, { kind: 'silence' }>['reason'],
  ): Extract<RoutingDecision, { kind: 'silence' }> => ({ kind: 'silence', reason });
  if (
    !validIncoming(message) ||
    !settings ||
    !['silent', 'normal', 'active'].includes(settings.responseMode) ||
    typeof settings.enabled !== 'boolean'
  )
    return silent('invalid_input');
  if (service) {
    const action = service.command.action;
    if (service.command.saveProfile) {
      if (
        action !== 'onboarding.self.manage' ||
        !service.allowed ||
        !settings.enabled ||
        settings.responseMode === 'silent' ||
        !message.isGroupChat ||
        message.isBot !== false
      )
        return silent('forbidden');
      return {
        kind: 'ordinary',
        reason: 'name',
        route: { kind: 'name', mode: settings.responseMode, isGroupChat: true },
      };
    }
    if (action === 'speech.say') {
      if (
        !service.allowed ||
        !settings.enabled ||
        settings.responseMode === 'silent' ||
        message.isBot !== false
      )
        return silent('forbidden');
      const kind = message.isGroupChat ? 'name' : 'direct_message';
      return {
        kind: 'ordinary',
        reason: kind,
        route: {
          kind,
          mode: message.isGroupChat ? settings.responseMode : 'normal',
          isGroupChat: message.isGroupChat,
          voiceCommand: message.replyAddress === 'unknown' ? 'unavailable_reply' : 'say',
        },
      };
    }
    if (
      action === 'context.self.manage' &&
      (message.isGroupChat ||
        message.chatId !== message.userId ||
        message.hasForwarded ||
        message.hasOtherAddress ||
        message.attachments.length ||
        message.replyAddress === 'unknown')
    )
      return silent('forbidden');
    const privatePreference = [
      'context.self.manage',
      'reminder.manage',
      'profile.self.address',
      'onboarding.self.manage',
      'persona.self.select',
    ].includes(action);
    const passport = action === 'chat.passport.read' || action === 'chat.passport.edit';
    const persona = action === 'chat.persona.read' || action === 'chat.persona.select';
    const participantCommand =
      service.command.minimumRole === 'member' &&
      (service.command.action === 'chat.pause' ||
        service.command.action === 'profile.self.manage' ||
        action === 'commands.read' ||
        action === 'chat.passport.read' ||
        action === 'chat.persona.read' ||
        privatePreference);
    if (
      !service.allowed ||
      (action === 'commands.read' &&
        settings.responseMode === 'silent' &&
        service.role === 'member') ||
      (service.command.journalLabel !== undefined && message.isBot !== false) ||
      (privatePreference &&
        (!settings.enabled || settings.responseMode === 'silent' || message.isBot !== false)) ||
      (passport &&
        (!settings.enabled || (settings.responseMode === 'silent' && service.role === 'member'))) ||
      (persona &&
        (!settings.enabled ||
          (action === 'chat.persona.read' &&
            settings.responseMode === 'silent' &&
            (!message.isGroupChat || service.role === 'member')))) ||
      (service.role === 'member' && !participantCommand) ||
      (service.command.minimumRole === 'owner' && service.role !== 'owner') ||
      (!settings.enabled && service.role !== 'owner')
    )
      return silent('forbidden');
    return { kind: 'service', reason: 'service' };
  }
  if (!settings.enabled) return silent('disabled');
  if (message.isBot === 'unknown') return silent('sender_unknown');
  if (message.isBot) return silent('sender_bot');
  if (settings.responseMode === 'silent') return silent('silent');
  const recording = message.attachments?.find(
    ({ voiceTranscript }) => voiceTranscript !== undefined,
  );
  if (recording && message.isGroupChat) {
    if (message.hasOtherAddress) return silent('reply_other');
    const platform = platformGroupRoute(message);
    if (
      platform === 'reply_unknown' ||
      platform === 'reply_other' ||
      message.replyAddress === 'other'
    )
      return silent(platform === 'reply_unknown' ? platform : 'reply_other');
    const named =
      !message.hasForwarded &&
      (voiceAddressesName(message.text) ||
        message.attachments.some(
          ({ voiceTranscript }) =>
            voiceTranscript?.state === 'ready' && voiceAddressesName(voiceTranscript.text),
        ));
    const kind = platform ?? (named ? 'name' : null);
    return kind
      ? {
          kind: 'ordinary',
          reason: kind,
          route: { kind, mode: settings.responseMode, isGroupChat: true },
        }
      : silent('not_addressed');
  }
  // Имя адресует Пеньку реплику к записи. Форму ответа выбирает модель после проверки источника.
  if (
    message.isGroupChat &&
    message.replyHasVoice &&
    attachmentReplyAddress(message) &&
    /^\s*пен[её]к[,! ]+/iu.test(message.text)
  ) {
    return {
      kind: 'ordinary',
      reason: 'name',
      route: { kind: 'name', mode: settings.responseMode, isGroupChat: true },
    };
  }
  if (
    input.ownTaskReply &&
    message.isGroupChat &&
    message.replyAddress === 'other' &&
    message.replyAuthorId === message.userId &&
    message.replyToMessageId &&
    !message.hasForwarded &&
    !message.hasOtherAddress &&
    !message.attachments.length
  )
    return {
      kind: 'ordinary',
      reason: 'reply',
      route: { kind: 'reply', mode: settings.responseMode, isGroupChat: true },
    };
  const gate = message.isGroupChat ? input.replyGate : undefined;
  const photoName =
    gate &&
    attachmentReplyAddress(message) &&
    matchGroupBotName(ownNameText(message.literalText ?? message.text), gate.glossary);
  const kind = message.isGroupChat
    ? gate
      ? (platformGroupRoute(message, !!photoName) ??
        (!photoName && input.questionnaireName ? 'name' : null))
      : ordinaryGroupRoute(message, input.questionnaireName)
    : 'direct_message';
  if (kind === 'reply_unknown' || kind === 'reply_other') return silent(kind);
  if (!kind) {
    if (gate) {
      if (!message.text.trim()) return silent('not_addressed');
      const name = matchGroupBotName(message.literalText ?? message.text, gate.glossary);
      const initiative =
        !name &&
        settings.responseMode === 'active' &&
        gate.allowInitiative &&
        message.attachments.length === 0;
      return initiative || name
        ? {
            kind: 'assessment',
            reason: 'assessment',
            assessment: {
              kind: initiative ? 'initiative' : 'name',
              ...name,
            },
          }
        : silent('not_addressed');
    }
    const initiative =
      input.considerInitiative && settings.responseMode === 'active'
        ? autonomousCause(message)
        : undefined;
    return initiative ? { ...silent('not_addressed'), initiative } : silent('not_addressed');
  }
  const mode = !message.isGroupChat ? 'normal' : settings.responseMode;
  return {
    kind: 'ordinary',
    reason: kind,
    route: { kind, mode, isGroupChat: message.isGroupChat },
  };
}
