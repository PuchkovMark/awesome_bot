export type MediaTopic = 'image' | 'web';
export const requestMedia = Symbol('media supplied to this model attempt');
export const mediaOperations = [
  'photo_model',
  'image_order',
  'image_attempt',
  'image_result',
  'image_caption',
  'image_used',
  'delivered_photo',
  'delivered_slide',
  'search',
  'serper',
  'tavily',
  'page',
  'product_check',
  'extract',
  'research_create',
  'research_status',
] as const;
export const mediaOutcomes = [
  'started',
  'ready',
  'ok',
  'empty',
  'unusable',
  'mentioned',
  'filtered',
  'redirect',
  'quota',
  'failed',
  'unknown',
  'timeout',
  'limit',
  'cancelled',
  'denied',
] as const;
export const mediaSources = [
  'message',
  'reply',
  'answer',
  'slide',
  'attachment',
  'generated',
  'internet',
  'facts',
  'news',
  'places',
  'image',
  'video',
  'audio',
  'pdf',
  'product',
] as const;
export interface MediaActivity {
  operation: (typeof mediaOperations)[number];
  outcome: (typeof mediaOutcomes)[number];
  source?: (typeof mediaSources)[number];
  durationMs?: number;
  imageIssue?: import('./image-generation').ImageIssue;
  httpStatus?: number;
  imageSize?: import('./image-generation').ImageSizeFailure;
}
export type ObserveMedia = (event: MediaActivity, stableKey?: string, edit?: boolean) => void;
