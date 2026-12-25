import type { ConnectionScope, IncomingMessage } from '../contracts/index';
import { randomBytes } from 'node:crypto';
import type { PublicationGuard } from '../core/message-router/publication-service';
import type { Storage } from '../storage/types';
import type { createVkChannel } from '../channels/vk/channel';
import { vkLocalId } from '../channels/vk/outbound';
import { prepareQuestionnairePicture } from '../images/questionnaire-picture';
import { questionnairePictureStore } from '../storage/questionnaire-picture';

type Channel = Pick<ReturnType<typeof createVkChannel>, 'messagePhoto' | 'replyGroupControl'>;
const help =
  'Прикрепите свою фотографию к команде /анкета фото или ответьте командой на свой рисунок Пенька. Для снятия используйте /анкета фото снять.';
const unavailable =
  'Не удалось подтвердить выбор. Проверьте доступ к анкете и исходнику и выберите картинку заново.';
export function pictureCommand(text: string) {
  const match = /^\/анкета\s+фото(?:\s+(.+))?$/iu.exec(text.trim());
  return match ? { picture: (match[1] ?? '').trim().toLowerCase() } : undefined;
}

const attach =
  /^(?:замени|поменяй|обнови|измени|прикрепи(?:ть)?|закрепи(?:ть)?|сохрани(?:ть)?|добавь|добавить|поставь|поставить|установи(?:ть)?)$/u;
const image =
  /^(?:(?:вот )?(?:эту|этот|это|мою|мой|мое) )?(?:фото|фотку|фотографию|картинку|картину|рисунок|изображение)$/u;
const destination = /^(?:[кв] (?:моей |своей )?анкете|в (?:(?:мою |свою )?анкету|анкету мою))$/u;
const displayPurpose =
  /(?: и)? чтобы (?:(?:если|когда) (?:кто то )?(?:спросит|попросит|откроют|покажут) (?:мою )?анкету (?:то )?|при просмотре )?(?:внизу )?(?:эта )?(?:картинка|фотография) была (?:прикреплена|видна)$/u;

// Для своего вложения нужна явная просьба. Выбор рисунка подтверждают отдельно.
export function pictureRequest(message: IncomingMessage): boolean {
  if (
    !message.isGroupChat ||
    message.isBot !== false ||
    message.hasForwarded ||
    message.hasOtherAddress ||
    message.unverifiedReplyToMessageId ||
    message.replyAddress === 'other' ||
    message.replyAddress === 'unknown' ||
    Boolean(message.replyToMessageId) !== message.isReplyToBot
  )
    return false;
  const text = message.text.trim().normalize('NFC').toLowerCase().replaceAll('ё', 'е');
  if (
    message.attachments.length &&
    (text.includes('?') || /(?:^|[ ,])(?:можно|можешь|если|как)(?:\s|$)/u.test(text))
  )
    return false;
  if (text.length > 300 || !/^[а-я\s,.!?:–—-]+$/u.test(text)) return false;
  const words = text
    .replace(/[,.:!?–—-]+/gu, ' ')
    .trim()
    .split(/\s+/u);
  if (words[0] === 'пенек') words.shift();
  else if (!message.isReplyToBot && !message.isMentioned) return false;
  const phrase = words
    .filter((word) => word !== 'пожалуйста')
    .join(' ')
    .replace(/^(?:а )?(?:ты )?можешь /u, '')
    .replace(displayPurpose, '')
    .replace(/^(картинку|фотографию) (?:вот )?эту которую я (?:скинул|отправил)а? /u, '$1 ');
  const parts = phrase.split(' ');
  const verb = parts.findIndex((word) => attach.test(word));
  if (verb < 0) return false;
  parts.splice(verb, 1);
  if (destination.test(parts.join(' ')))
    return (
      message.replyHasPhoto === true || message.attachments.some((item) => item.kind === 'photo')
    );
  // Оба дополнения должны целиком относиться к одному действию.
  for (let i = 1; i < parts.length; i++) {
    const left = parts.slice(0, i).join(' ');
    const right = parts.slice(i).join(' ');
    if (
      (image.test(left) && destination.test(right)) ||
      (destination.test(left) && image.test(right))
    )
      return true;
  }
  return false;
}

export async function changeQuestionnairePicture(
  storage: Storage,
  channel: Channel,
  scope: ConnectionScope,
  message: IncomingMessage,
  action: string,
  guard: PublicationGuard,
) {
  const target = { scope, user: message.userId };
  const store = questionnairePictureStore(storage);
  const say = async (text: string, current: () => boolean = () => true) => {
    if (guard.isCurrent() && current() && (await guard.allow()) && current())
      await channel.replyGroupControl(scope, text, {
        ...guard,
        isCurrent: () => guard.isCurrent() && current(),
      });
  };
  const confirmation = /^подтвердить ([0-9a-f]{16})$/u.exec(action)?.[1];
  const count = message.attachments.length;
  if (
    !message.isGroupChat ||
    message.hasForwarded ||
    message.hasOtherAddress ||
    message.unverifiedReplyToMessageId ||
    message.isBot !== false ||
    !(await guard.allow())
  )
    return;
  try {
    const apply = async (
      confirmation: string,
      direct?: { id: number; signature: string; reference: string; command: string; at: number },
    ) => {
      const receipt = () => store.current(target, confirmation, Date.now());
      if (receipt()) return say('Этот выбор уже применён.', receipt);
      const pending = () => {
        if (!direct) return store.pending(target, confirmation, Date.now());
        const row = store.attachment(target, direct.command, direct.at, Date.now());
        if (row?.id === direct.id && row.signature === direct.signature)
          return {
            command: direct.command,
            source_timestamp: direct.at,
            photo_ref: direct.reference,
            drawing_id: null,
          };
      };
      const row = pending();
      if (!row || (!direct && row.command === message.messageId)) return say(unavailable);
      const current = () => guard.isCurrent() && !!pending();
      let bytes: Buffer | undefined;
      if (row.photo_ref) {
        const source = {
          messageId: row.command,
          userId: message.userId,
          timestamp: row.source_timestamp,
          attachmentCount: 1,
        };
        const check = () =>
          channel.messagePhoto?.(scope, source, source, row.photo_ref ?? undefined, {
            signal: guard.signal,
            isCurrent: current,
          });
        const found = await check();
        if (found?.kind !== 'found' || !current()) return say(unavailable);
        const input = await found.download();
        if (!input || !current()) return say(unavailable);
        bytes = await prepareQuestionnairePicture(input);
        if (!bytes || !current() || (await check())?.kind !== 'found') return say(unavailable);
      } else if (row.drawing_id !== null) {
        const photo = store.drawing(target, confirmation, Date.now());
        if (!photo) return say(unavailable);
        bytes = await prepareQuestionnairePicture(photo);
        if (!bytes) return say(unavailable);
      }
      if (!current() || !(await guard.allow()) || !current()) return say(unavailable);
      const result = store.commit(target, confirmation, bytes, Date.now(), direct);
      if (!result || !receipt()) return say(unavailable);
      return say(
        result === 'removed'
          ? 'Картинку из анкеты снял. Текст оставил.'
          : result === 'saved'
            ? 'Картинку в анкете сохранил.' +
              (direct
                ? ' Участники беседы увидят её с анкетой. Копия хранится до замены, снятия или удаления анкеты.'
                : '')
            : 'Этот выбор уже применён.',
        receipt,
      );
    };
    if (confirmation)
      return count || message.replyToMessageId ? await say(help) : await apply(confirmation);
    if (action !== 'снять' && action !== '' && !/^[1-3]$/u.test(action)) return await say(help);
    const remove = action === 'снять';
    const offer = (source: Parameters<typeof store.offer>[1]) =>
      store.offer(target, source, message.messageId, message.timestamp, Date.now());
    let code: string | undefined;
    if (remove && !count && !message.replyToMessageId) code = offer({ remove: true });
    else if (!action && count === 1 && (!message.replyToMessageId || message.isReplyToBot)) {
      const photo = message.attachments[0]!;
      const user = vkLocalId(message.userId);
      if (photo.kind !== 'photo' || !user || !photo.reference?.startsWith(user + ':'))
        return await say('Можно прикрепить только одно своё фото.');
      const source = store.attachment(target, message.messageId, message.timestamp, Date.now());
      if (!source) return await say(unavailable);
      return await apply(randomBytes(8).toString('hex'), {
        ...source,
        command: message.messageId,
        at: message.timestamp,
        reference: photo.reference,
      });
    } else if (!remove && !count && message.isReplyToBot && message.replyToMessageId) {
      const candidates = store.drawings(target, message.replyToMessageId, Date.now());
      if (candidates.length > 1 && !action)
        return await say(
          'Ответьте на подборку командой /анкета фото и укажите номер своего рисунка от одного до трёх.',
        );
      const drawing = candidates[Number(action || 1) - 1];
      if (!drawing) return await say(help);
      code = offer({ drawing });
    } else return await say(help);
    if (!code) return await say(unavailable);
    const notice = remove
      ? 'Снять фото из вашей анкеты в этой беседе? Ответы останутся.'
      : 'Прикрепить эту картинку к вашей анкете? Она заменит прежнюю. Участники этой беседы увидят её при просмотре заполненной анкеты. Копия хранится до замены, снятия или удаления анкеты, даже после истечения 30 дней в архиве. Подтверждая, вы разрешаете использовать эту картинку.';
    const issued = code;
    return await say(
      notice + ' В течение 15 минут отправьте отдельную команду /анкета фото подтвердить ' + issued,
      () => !!store.pending(target, issued, Date.now()),
    );
  } catch {
    if (guard.isCurrent()) return say('Не смог проверить результат. Откройте /анкета показать.');
  }
}
