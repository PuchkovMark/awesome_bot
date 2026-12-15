import type { DisclosureVersion } from '../../storage/chat-disclosure-store';
import { timezoneCommand } from './timezone';

export const choiceDisclosure =
  'В обычном и активном режимах провайдер может получить короткий выбор без имени бота, мой вопрос и реплики между ними для проверки связи, даже если я промолчу.';
export const activeGroupReplyDisclosure =
  'В активном режиме провайдер может получить обычную реплику без имени бота и последние сообщения беседы, даже если бот промолчит.';
export const messagePhotoDisclosure =
  'Если вы спрашиваете о картинке, выбранное фото из этого чата передаётся в OpenCode Go вместе с вопросом.';
export const messageDocumentDisclosure =
  'Если вы спрашиваете о документе или просите конспект или презентацию, текст выбранного файла из этого чата передаётся в OpenCode Go.';

export const imageGenerationDisclosure =
  'По просьбе нарисовать картинку OpenAI получает описание рисунка. Это также касается новых рисунков для презентаций.';
export const webSearchDisclosure =
  'Для поиска в интернете Serper и Tavily могут получить поисковые слова, город и параметры поиска. Для чтения статьи Tavily может получить её публичный адрес, для исследования по вашей просьбе — тему. Фото и переписка этим сервисам не передаются.';

export const reminderDisclosure =
  'По вашему вопросу о личных напоминаниях в этой личке OpenCode Go может получить текст и сроки ваших назначений.';

export const previousSpeechDisclosure =
  'Пенёк отвечает синтезированным голосом. Для голосового ответа или команды /скажи текст передаётся в OpenAI. Если у адресованной Пеньку записи нет готовой расшифровки VK, для распознавания в OpenAI передаётся запись.';

export const speechDisclosure =
  'Пенёк в фоне получает текст новых голосовых сообщений и доступной речи в кружочках. Если нет текста VK, распознавание возможно только локально. Текст используется для контекста, поиска и пересказа и может передаваться модели. ' +
  'Пенёк отвечает синтезированным голосом. Для озвучки ответа и команды /скажи в OpenAI передаётся только текст.';

export function includesSpeechDisclosure(version: DisclosureVersion | undefined): boolean {
  return version?.detailsText.includes(speechDisclosure) === true;
}

export function introductionText(
  version: DisclosureVersion,
  timezone: string,
  rights: string,
  update: boolean,
): string {
  const title = update ? 'Обновлены условия работы с сообщениями.' : 'Пенёк подключён к беседе.';
  return [
    title,
    `Для ответа в ${version.provider} передаются обращение и последние сообщения этой беседы.`,
    activeGroupReplyDisclosure,
    ...(version.detailsText.includes(choiceDisclosure) ? [choiceDisclosure] : []),
    ...(version.provider === 'OpenCode Go' ? [messagePhotoDisclosure] : []),
    ...(includesSpeechDisclosure(version) ? [speechDisclosure] : []),
    ...(version.detailsText.includes(messageDocumentDisclosure) ? [messageDocumentDisclosure] : []),
    ...(version.detailsText.includes(imageGenerationDisclosure) ? [imageGenerationDisclosure] : []),
    ...(version.detailsText.includes(webSearchDisclosure) ? [webSearchDisclosure] : []),
    `Подробности раскрытия (версия ${version.version}): ${version.detailsUrl}`,
    `По вопросам о данных обращайтесь к владельцу бота: ${version.ownerContact}. Владелец может вручную удалить данные беседы.`,
    ...(version.profileNotice ? [version.profileNotice] : []),
    rights,
    `Часовой пояс: ${timezone}. Изменение администратором бота или владельцем: ${timezoneCommand} <пояс>.`,
    ...(update ? [] : ['Список команд — /помощь']),
  ].join('\n');
}
