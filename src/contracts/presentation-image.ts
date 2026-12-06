import type { ConnectionScope } from './lifecycle';
import type { PublicationPartState } from './adapter';

export interface PresentationImage {
  readonly mediaType: 'image/jpeg' | 'image/png';
  readonly base64: string;
  readonly credit?: string;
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

export interface FoundPhotoPublication {
  readonly photos: readonly PresentationImage[];
  readonly uploaded: (index: number) => string | null;
  readonly rememberUpload: (index: number, attachment: string) => void;
  readonly part: PublicationPartState;
}

export interface WebAnswer {
  readonly text: string;
  readonly sources: readonly string[];
  readonly photos: readonly FoundPresentationImage[];
}
