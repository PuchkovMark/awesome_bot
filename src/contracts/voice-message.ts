export const maxRecordingSeconds = 120;
export const maxRecordingBytes = 8 * 1024 * 1024;

export type VoiceTranscript =
  | { readonly state: 'ready'; readonly text: string }
  | { readonly state: 'absent' | 'pending' | 'empty' | 'error' };

export function usableTranscript(text: string) {
  const clean = text.trim();
  return clean.length <= 16384 &&
    !clean.includes('\0') &&
    /[\p{L}\p{N}]/u.test(
      clean.replace(/\[(?:неразборчиво|музыка|шум|тишина|аплодисменты|music|silence)\]/giu, ''),
    )
    ? clean
    : null;
}

export interface VoiceRecording {
  readonly reference?: string;
  readonly position?: number;
  readonly durationSeconds?: number;
  readonly transcript: VoiceTranscript;
}

export interface RecordingAudio {
  readonly bytes: Uint8Array;
  readonly type: 'audio/ogg' | 'audio/mpeg' | 'audio/wav';
  readonly durationSeconds: number;
}

export interface LocalRecognizer {
  transcribe(
    audio: RecordingAudio,
    signal: AbortSignal,
  ): Promise<
    | { readonly kind: 'transcript'; readonly text: string; readonly cpuMs?: number }
    | { readonly kind: 'failed'; readonly cpuMs?: number }
  >;
}

export interface VoiceSource {
  readonly recordings?: readonly { position: number; reference: string | null }[];
  readonly messageId: string;
  readonly userId: import('./identifiers').UserId;
  readonly timestamp: number;
  readonly text: string;
}

export interface VoiceAccessGuard {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

export interface VoiceMessagePort {
  check(
    chatId: import('./identifiers').ChatId,
    question: VoiceSource,
    selected: VoiceSource | undefined,
    guard: VoiceAccessGuard,
  ): Promise<'current' | 'question_unavailable' | 'source_unavailable'>;
  inspect(
    chatId: import('./identifiers').ChatId,
    question: VoiceSource,
    recording: VoiceRecording,
    guard: VoiceAccessGuard,
  ): Promise<VoiceTranscript | null>;
  download(
    chatId: import('./identifiers').ChatId,
    question: VoiceSource,
    recording: VoiceRecording,
    guard: VoiceAccessGuard,
  ): Promise<RecordingAudio | null>;
  upload(
    chatId: import('./identifiers').ChatId,
    wave: Uint8Array,
    guard: VoiceAccessGuard,
  ): Promise<string | null>;
}

export interface VoicePublication {
  readonly reference: string;
  readonly part: import('./adapter').PublicationPartState & {
    readonly observedThrough: string | null;
  };
}
