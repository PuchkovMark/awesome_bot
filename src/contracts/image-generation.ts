import type { PublicationPartState } from './adapter';
import type { PresentationImage } from './presentation-image';

export const imageAuthorLimit = 10;
export const imageChatLimit = 30;
export const imageBudgetWindowMs = 24 * 60 * 60 * 1000;

export const standaloneImageSize = '1024x1024';

export type GeneratedImageSize = '1024x1024' | '1536x1024';
export type GenerateImage = (
  description: string,
  size: GeneratedImageSize,
  signal: AbortSignal,
  source?: import('./message-image').MessageImage,
) => Promise<
  | {
      readonly kind: 'ready';
      readonly photo: PresentationImage;
      readonly inputTokens?: number;
      readonly outputTokens?: number;
    }
  | { readonly kind: 'rejected' | 'unknown' }
>;

export interface GeneratedPhotoPublication {
  readonly photo: PresentationImage;
  readonly uploaded: () => string | null;
  readonly rememberUpload: (attachment: string) => void;
  readonly part: PublicationPartState;
}
