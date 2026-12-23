import type { DisclosurePublication, DisclosureVersion } from '../../storage/chat-disclosure-store';
import { canonicalTimezone, timezoneCommand } from './timezone';

export const choiceDisclosure =
  'В обычном и активном режимах провайдер может получить короткий выбор без имени бота, мой вопрос и реплики между ними для проверки связи, даже если я промолчу.';
export const activeGroupReplyDisclosure =
  'В активном режиме провайдер может получить обычную реплику без имени бота и последние сообщения беседы, даже если бот промолчит.';
export const messagePhotoDisclosure =
  'По вашему вопросу OpenCode Go получает до 9 фото из выбранного сообщения в этом чате. При поиске товара во внешний поиск попадает только обезличенное описание без снимков.';
export const previousMessagePhotoDisclosure =
  'Если вы спрашиваете о картинке, выбранное фото из этого чата передаётся в OpenCode Go вместе с вопросом.';
export const messageDocumentDisclosure =
  'Если вы спрашиваете о документе или просите конспект или презентацию, текст выбранного файла из этого чата передаётся в OpenCode Go.';

export const previousImageGenerationDisclosure =
  'По просьбе нарисовать картинку OpenAI получает описание рисунка. Это также касается новых рисунков для презентаций.';
export const memberCardDisclosure =
  'Публичные ответы и выбранную картинку анкеты видят участники беседы, её администраторы Пенька и владелец Пенька, даже если он не входит в беседу. Этой же аудитории доступны доставленные рисунки и правки за 30 суток.';
export const drawingArchiveDisclosure =
  'Готовые рисунки и правки хранятся 30 дней. В беседе их могут найти участники этой беседы, в личке доступны только свои. Работы без подтверждения доставки видны только заказчику.';
export const imageEditDisclosure =
  previousImageGenerationDisclosure +
  ' При просьбе изменить фотографию OpenAI получит выбранное фото и текст просьбы.';
export const imageGenerationDisclosure = imageEditDisclosure + ' ' + drawingArchiveDisclosure;
export const weatherDisclosure =
  'Для прогноза Open-Meteo получает координаты центра города и параметры погоды. Личное местоположение и переписка не передаются.';
export const previousWebSearchDisclosure =
  'Для поиска в интернете Serper и Tavily могут получить поисковые слова, город и параметры поиска. Для чтения статьи Tavily может получить её публичный адрес, для исследования по вашей просьбе — тему. Фото и переписка этим сервисам не передаются.';
export const webSearchDisclosure =
  previousWebSearchDisclosure +
  ' Для товаров локальный SearXNG передаёт обезличенное описание и домен поисковикам Яндекс и Bing. Площадки получают запросы публичных карточек и характеристик.';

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

const zoneLabel = 'Часовой пояс — ';
const zoneEnd = ` (${timezoneCommand}).`;

export function introductionText(
  version: DisclosureVersion,
  timezone: string,
  update: boolean,
): string {
  const title = update ? 'Обновились условия работы Пенька.' : 'Пенёк подключён к беседе.';
  const facts = version.profileNotice ? 'запоминать отдельные факты о вас и ' : '';
  return [
    `${title} Я могу ${facts}обрабатывать сообщения и вложения через внешние сервисы.`,
    ...(version.detailsText.includes(drawingArchiveDisclosure) ? [drawingArchiveDisclosure] : []),
    ...(version.detailsText.includes(memberCardDisclosure) ? [memberCardDisclosure] : []),
    ...(version.profileNotice ? ['Отключить профиль — /отключить-профиль.'] : []),
    `${zoneLabel}${timezone}${zoneEnd} Список команд — /помощь`,
  ].join('\n');
}

const groupFeatures = new Set([
  choiceDisclosure,
  messagePhotoDisclosure,
  messageDocumentDisclosure,
  imageGenerationDisclosure,
  weatherDisclosure,
  webSearchDisclosure,
  speechDisclosure,
]);

// Краткий формат создаёт только сверка бесед. Сверяем всю сохранённую публикацию
// с её собственной версией и поясом на момент отправки, даже если позже пояс менялся.
export function noticeCovers(
  version: DisclosureVersion,
  row: Pick<DisclosurePublication, 'kind' | 'text'> & { readonly wordingPrefix?: string | null },
  fragment: string,
): boolean {
  const { kind } = row;
  // Префикс получен из подтверждённой публикации. Нельзя произвольно
  // отбросить первую строку или принять фразу модели за обязательные сведения.
  const prefix = row.wordingPrefix ?? '';
  if (!row.text?.startsWith(prefix) || kind === 'owner' || !fragment) return false;
  const text = row.text.slice(prefix.length);
  if (text.includes(fragment)) return true;
  const start = text.lastIndexOf(zoneLabel);
  if (start < 0) return false;
  const end = text.indexOf(zoneEnd, start);
  if (end < 0) return false;
  const zone = text.slice(start + zoneLabel.length, end);
  if (
    canonicalTimezone(zone) !== zone ||
    text !== introductionText(version, zone, kind === 'update')
  )
    return false;
  // Активный режим входил в каждое групповое вступление независимо от detailsText.
  if (fragment === activeGroupReplyDisclosure) return true;
  if (fragment === messagePhotoDisclosure && version.provider !== 'OpenCode Go') return false;
  return groupFeatures.has(fragment) && version.detailsText.includes(fragment);
}
