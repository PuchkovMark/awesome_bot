import type { PhotoMessage, PhotoReadGuard } from './message-image';
import type { ConnectionScope } from './lifecycle';

export const documentAuthorLimit = 10;
export const documentChatLimit = 30;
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

export type MessageDocumentPort<Scope extends Pick<ConnectionScope, 'chatId'> = ConnectionScope> = (
  scope: Scope,
  question: PhotoMessage,
  source: PhotoMessage,
  reference: string | undefined,
  guard: PhotoReadGuard,
) => Promise<MessageDocument>;

export const createdFileTypes = {
  xlsx: {
    name: 'document.xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
  pdf: { name: 'document.pdf', mime: 'application/pdf' },
  docx: {
    name: 'document.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  json: { name: 'document.json', mime: 'application/json' },
  csv: { name: 'document.csv', mime: 'text/csv; charset=utf-8' },
  txt: { name: 'document.txt', mime: 'text/plain; charset=utf-8' },
} as const;
export type CreatedFormat = keyof typeof createdFileTypes;
export const createdFormats = Object.keys(createdFileTypes) as CreatedFormat[];

export interface DocumentOutput {
  readonly name:
    | 'summary.md'
    | 'summary.txt'
    | 'presentation.pptx'
    | (typeof createdFileTypes)[CreatedFormat]['name'];
  readonly bytes: Uint8Array;
  readonly replyPhoto?: import('./presentation-image').PresentationImage;
}

export interface DocumentPublication {
  /** Только фактическая передача файла, включая отказы до отправки сообщения. */
  readonly onUpload?: (from: number, through: number) => void;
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

export function documentMime(name: DocumentOutput['name']) {
  for (const type of Object.values(createdFileTypes)) if (type.name === name) return type.mime;
  switch (name) {
    case 'presentation.pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    default:
      return 'text/plain; charset=utf-8';
  }
}
