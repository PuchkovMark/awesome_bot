import type { CapabilitySnapshot } from '../contracts/capabilities';
import {
  standaloneImageSize,
  imageAuthorLimit,
  imageChatLimit,
} from '../contracts/image-generation';
import {
  createdFormats,
  documentAuthorLimit,
  documentChatLimit,
  maxDocumentBytes,
} from '../contracts/message-document';

export function mediaCapabilities(
  caps: CapabilitySnapshot,
  images: boolean,
  documents: boolean,
  group: boolean,
  documentQuota: 'standard' | 'exempt' = 'standard',
) {
  const draw = images && caps.support.uploadPhoto === 'supported';
  const files = documents && caps.support.uploadDocument === 'supported';
  if (!draw && !files) return 'Создание рисунков и файлов недоступно. Коротко откажи.';
  return [
    draw
      ? 'Самостоятельный рисунок: одно изображение ' +
        standaloneImageSize.replace('x', '×') +
        ' за просьбу. Для правки одного фото из обращения или ответа вызови generate_image. Для рисунка или правки команда не нужна. Альбомы новых рисунков и 4К недоступны. Лимит за 24 ч: ' +
        imageAuthorLimit +
        ' на автора' +
        (group ? ', ' + imageChatLimit + ' на беседу.' : '.')
      : 'Генерация рисунков в этом чате недоступна.',
    files
      ? 'Форматы для готового содержания (' +
        createdFormats
          .map((f) =>
            f === 'docx' ? 'Word (DOCX)' : f === 'xlsx' ? 'Excel (XLSX)' : f.toUpperCase(),
          )
          .join(', ') +
        '). Если из разговора известен лишь формат, весь ответ — один короткий вопрос о теме. Подтверждай только фактическое вложение. Доступны PPTX по теме и преобразование приложенного Word/TXT в Word или PDF. Предел файла ' +
        maxDocumentBytes / (1024 * 1024) +
        ' МиБ. ' +
        (documentQuota === 'exempt'
          ? 'Число документов без суточного ограничения.'
          : 'Обработок за 24 ч: ' +
            documentAuthorLimit +
            ' на автора' +
            (group ? ', ' + documentChatLimit + ' на беседу.' : '.'))
      : 'Отправка документов в этом чате недоступна.',
    'До действий оцени всю просьбу: число отдельных работ, размер и формат. На вопрос о возможности ответь только про то, о чём спросили. Чрезмерный заказ отклони целиком одной-двумя короткими фразами в манере Пенька. Назови причину и остановись. Без перечня возможностей, альтернатив, встречных вопросов и частичной работы. Остаток и срок называй только по данным инструмента.',
  ].join(' ');
}
