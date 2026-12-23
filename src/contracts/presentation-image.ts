import type { ProductConstraints } from './product-conditions';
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
  readonly imageOnly?: true;
  readonly photos: readonly PresentationImage[];
  readonly uploaded: (index: number) => string | null;
  readonly rememberUpload: (index: number, attachment: string) => void;
  readonly part: PublicationPartState;
}

export interface ProductPosition {
  readonly url: string;
  readonly title: string;
  readonly variant?: string;
  readonly seller?: string;
  readonly condition?: string;
  readonly sku?: string;
  readonly offerId?: string;
  readonly city?: string;
}

/** Условия подбора без цен из старой выдачи и временных ссылок модели. */
export interface ProductSelection {
  readonly items: readonly ProductPosition[];
  readonly query: string;
  readonly city?: string;
  readonly budget?: number;
  readonly marketplace?: 'ozon' | 'wildberries' | 'yandex_market' | 'avito';
  readonly conditions?: ProductConstraints;
  readonly previousAnswer?: number;
}

export interface WebAnswer {
  /** Уточнение до вызова или подстановка сведений из проверенных источников. */
  readonly wording?: 'searchClarify' | 'searchNotCalled';
  readonly replacement?: true;
  readonly selection?: readonly import('./shown-item').ShownItem[];
  readonly text: string;
  readonly sources: readonly string[];
  readonly photos: readonly FoundPresentationImage[];
  readonly products?: ProductSelection;
  readonly researchPending?: true;
}
