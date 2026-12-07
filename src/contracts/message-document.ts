import type { PhotoMessage, PhotoReadGuard } from './message-image';
import type { ConnectionScope } from './lifecycle';

export const maxDocumentBytes = 8 * 1024 * 1024;

export interface DocumentFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface DocumentChoice {
  readonly name: string;
  readonly reference: string;
}

export type MessageDocument =
  | { readonly kind: 'multiple_documents'; readonly choices: readonly DocumentChoice[] }
  | {
      readonly kind: 'found';
      readonly reference: string;
      download(): Promise<DocumentFile | 'file_limit' | null>;
    }
  | {
      readonly kind:
        'not_document' | 'document_unavailable' | 'question_unavailable' | 'file_limit';
    };

export type MessageDocumentPort = (
  scope: ConnectionScope,
  question: PhotoMessage,
  source: PhotoMessage,
  reference: string | undefined,
  guard: PhotoReadGuard,
) => Promise<MessageDocument>;

export interface DocumentOutput {
  readonly name:
    'summary.md' | 'summary.txt' | 'presentation.pptx' | 'document.docx' | 'document.pdf';
  readonly bytes: Uint8Array;
  readonly replyPhoto?: import('./presentation-image').PresentationImage;
}

export interface DocumentPublication {
  readonly files: readonly {
    readonly file: DocumentOutput;
    readonly uploaded: () => string | null;
    readonly rememberUpload: (reference: string) => void;
  }[];
  readonly replyPhoto?: import('./presentation-image').PresentationImage;
  readonly uploadedPhoto: () => string | null;
  readonly rememberPhoto: (reference: string) => void;
  readonly part: import('./adapter').PublicationPartState;
}
