import type { ChatId } from './index';

export interface RecapCandidate {
  readonly id: number;
  readonly platformId: string;
  readonly authorId: string;
  readonly role: 'user' | 'assistant';
  readonly timestamp: number;
  readonly text: string;
}
export type RecapVerification =
  | { id: number; outcome: 'confirmed'; editedText: string | null }
  | { id: number; outcome: 'missing' | 'mismatch' | 'deleted' };

export type VerifyRecapMessages = (
  chatId: ChatId,
  candidates: readonly RecapCandidate[],
  current: () => boolean,
) => Promise<readonly RecapVerification[]>;
