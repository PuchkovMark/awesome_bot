import type { ConnectionScope } from './lifecycle';

export interface PresentationImage {
  readonly mediaType: 'image/jpeg' | 'image/png';
  readonly base64: string;
}

export interface PresentationImageRequest {
  readonly scope: ConnectionScope;
  readonly jobId: number;
  readonly slide: number;
  readonly description: string;
  readonly signal: AbortSignal;
  readonly current: () => boolean;
}

export interface GeneratedPresentationImage extends PresentationImage {
  readonly kind: 'generated';
}

export interface FoundPresentationImage extends PresentationImage {
  readonly kind: 'found';
  readonly source: string;
}

export interface PresentationImageProviders {
  generate?(request: PresentationImageRequest): Promise<GeneratedPresentationImage | null>;
  search?(request: PresentationImageRequest): Promise<FoundPresentationImage | null>;
}
