export type VoiceTranscript =
  | { readonly state: 'ready'; readonly text: string }
  | { readonly state: 'absent' | 'pending' | 'empty' };

export interface VoiceRecording {
  readonly reference?: string;
  readonly transcript: VoiceTranscript;
}
