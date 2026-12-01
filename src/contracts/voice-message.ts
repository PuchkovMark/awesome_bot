export type VoiceTranscript =
  | { readonly state: 'ready'; readonly text: string }
  | { readonly state: 'absent' | 'pending' | 'empty' };

export interface VoiceRecording {
  readonly reference?: string;
  readonly transcript: VoiceTranscript;
}

export interface RecordingAudio {
  readonly bytes: Uint8Array;
  readonly type: 'audio/ogg' | 'audio/mpeg' | 'audio/wav';
  readonly durationSeconds: number;
}

export interface VoiceSource {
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
