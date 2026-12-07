import type { CapabilitySnapshot } from '../contracts/capabilities';
import { standaloneImageSize } from '../contracts/image-generation';
import { createdFormats, maxDocumentBytes } from '../contracts/message-document';

export function mediaCapabilities(caps: CapabilitySnapshot, images: boolean, documents: boolean) {
  const draw = images && caps.support.uploadPhoto === 'supported';
  const files = documents && caps.support.uploadDocument === 'supported';
  return [
    draw
      ? 'Самостоятельный рисунок: одно изображение ' +
        standaloneImageSize.replace('x', '×') +
        ' за просьбу.'
      : 'Генерация рисунков в этом чате недоступна.',
    files
      ? 'По теме или данным из разговора создай новый файл через create_file (' +
        createdFormats
          .map((f) =>
            f === 'docx' ? 'Word (DOCX)' : f === 'xlsx' ? 'Excel (XLSX)' : f.toUpperCase(),
          )
          .join(', ') +
        '). При ясной просьбе сразу подготовь содержание. Если тема неизвестна, спроси о ней. Подтверждай только фактическое вложение. Доступны PPTX по теме и преобразование приложенного Word/TXT в Word или PDF. Предел файла ' +
        maxDocumentBytes / (1024 * 1024) +
        ' МиБ.'
      : 'Отправка документов в этом чате недоступна.',
    'Оцени всю просьбу по смыслу до действий: сколько отдельных результатов нужно, размер, формат. На вопрос о возможностях ответь справкой. На чрезмерный или невыполнимый заказ коротко откажи в манере Пенька и закончи ответ. Без альтернатив, встречных вопросов и частичной работы. Не выдумывай остаток квоты или время сброса.',
  ].join(' ');
}
