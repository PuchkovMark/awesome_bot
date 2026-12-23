import type { Database } from 'better-sqlite3';
import type { ChatAction } from '../../contracts/index';
/** Подготовлено доверенной операцией текущего хода. Никаких вызовов при генерации ответа. */
export interface ActionPublication {
  readonly withWording?: (text: string) => ActionPublication;
  readonly text: string;
  readonly meme?: {
    readonly scene: string;
    readonly photo: import('../../contracts/presentation-image').PresentationImage;
  };
  /** Без запроса доставка остаётся у обычного текстового канала. */
  readonly request?: ChatAction;
  readonly fallback?: string;
  readonly fallbackConfirmed?: (db: Database, messageId: string, text: string) => void;
  readonly allow?: () => boolean | Promise<boolean>;
  readonly attempted?: (db: Database) => boolean;
  readonly failed?: (db: Database, status: 'unknown' | 'rejected') => void;
  readonly confirmed?: (db: Database, messageId: string, version: number) => void;
}
