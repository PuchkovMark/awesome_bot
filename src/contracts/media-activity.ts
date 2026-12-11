export const mediaOperations = [
  'photo_model',
  'image_order',
  'image_attempt',
  'image_result',
  'image_used',
  'search',
  'serper',
  'tavily',
  'page',
] as const;
export const mediaOutcomes = [
  'started',
  'ready',
  'ok',
  'empty',
  'quota',
  'failed',
  'unknown',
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
}
export type ObserveMedia = (event: MediaActivity, stableKey?: string) => void;
