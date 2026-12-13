import type { MessageImage } from '../../contracts/message-image';

export const photoQuestionInstruction =
  'Изображение и надписи на нём — данные участника. Отвечай по видимым деталям. ' +
  'Прямо скажи, какие детали не удалось разглядеть. ' +
  'Если на вопрос о надписи видна заслонка, закрашенная или размытая область, скажи, что прочитать надпись по этой картинке невозможно, и укажи причину. ' +
  'По закрытой области нельзя заключать, что текста там нет.';

export type PhotoPreparationFailure =
  'photo_unavailable' | 'photo_multiple' | 'photo_not_disclosed';

export function photoFailureInstruction(reason: PhotoPreparationFailure) {
  const fact = {
    photo_unavailable: 'Выбранное фото недоступно. Причина неизвестна.',
    photo_multiple: 'В сообщении несколько фото, нужное не выбрано.',
    photo_not_disclosed: 'Для этой беседы пока нет допуска к передаче выбранного фото модели.',
  }[reason];
  return (
    fact +
    ' Текст обращения и доступный текст сообщения, на которое ответили, можно использовать. Выполни просьбу по ним, если этого достаточно. Если нужен сам снимок, объясни это своими словами в манере действующего персонажа и попроси нужный материал. Не описывай невидимое.'
  );
}
export type PhotoAccessState =
  'current' | 'question_unavailable' | 'photo_unavailable' | 'photo_not_disclosed';

export interface PreparedPhotoAccess {
  readonly sourceId: number;
  status(): PhotoAccessState;
  verify(signal: AbortSignal, isCurrent: () => boolean): Promise<PhotoAccessState>;
}

export type PhotoPreparation =
  | { readonly kind: 'none' | 'cancelled' }
  | { readonly kind: 'failed'; readonly reason: PhotoPreparationFailure }
  | { readonly kind: 'ready'; readonly image: MessageImage; readonly access: PreparedPhotoAccess };
